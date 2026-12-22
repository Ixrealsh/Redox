// Voice notes and photos, understood by our own AI: a second ModelFlare key
// (MODELFLARE_MEDIA_KEY) on Gemini models, separate from the text AI. Kapso only
// hands over the file. The bot then carries on as if the customer had typed it.
import { liveShelf } from './store-client.mjs';

const ENDPOINT = 'https://modelflare.dev/v1/chat/completions';
const KAPSO = 'https://api.kapso.ai';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

/** Media settings from the environment, or null when no media key is set. */
export function mediaSettings(env = process.env) {
  const key = String(env.MODELFLARE_MEDIA_KEY || '').trim();
  if (!key) return null;
  const primary = String(env.MODELFLARE_MEDIA_MODEL || 'gemini-3.8-flash').trim();
  const backup = String(env.MODELFLARE_MEDIA_BACKUP ?? 'gemini-3.5-flash-lite').trim();
  return {
    key,
    models: [primary, backup].filter((m, i, all) => m && all.indexOf(m) === i),
    // Up to MEDIA_ATTEMPTS tries (5), two at most at once, all inside MEDIA_BUDGET_MS.
    attempts: clamp(Number(env.MEDIA_ATTEMPTS) || 5, 1, 8),
    attemptMs: clamp(Number(env.MEDIA_TIMEOUT_MS) || 45000, 5000, 120000),
    hedgeMs: clamp(Number(env.MEDIA_HEDGE_MS) || 20000, 1000, 120000),
    budgetMs: clamp(Number(env.MEDIA_BUDGET_MS) || 120000, 10000, 300000),
    maxBytes: 16 * 1048576,
  };
}

// ── Download ────────────────────────────────────────────────────────────────
async function bytesFrom(url, fetchImpl, maxBytes) {
  // No API key on the file link itself: it works without one, and a key must never follow a redirect.
  const response = await fetchImpl(url, { redirect: 'follow', signal: AbortSignal.timeout(25000) });
  if (!response.ok) throw new Error(`download failed (HTTP ${response.status})`);
  if (Number(response.headers.get('content-length')) > maxBytes) throw new Error('file too large');
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!bytes.length) throw new Error('empty file');
  if (bytes.length > maxBytes) throw new Error('file too large');
  return { bytes, mime: String(response.headers.get('content-type') || '').split(';')[0].trim() };
}

/** The file a customer sent: the link in the webhook first, then a fresh link from Kapso. */
export async function downloadMedia(file, env = process.env, { fetchImpl = fetch, maxBytes = 16 * 1048576 } = {}) {
  let lastError = new Error('no file link');
  for (let round = 0; round < 2; round++) {
    if (file?.url) {
      try { return await bytesFrom(file.url, fetchImpl, maxBytes); } catch (error) { lastError = error; }
    }
    if (file?.id && file?.pid && env.KAPSO_API_KEY) {
      try {
        const info = await fetchImpl(`${KAPSO}/meta/whatsapp/v24.0/${encodeURIComponent(file.id)}?phone_number_id=${encodeURIComponent(file.pid)}`,
          { headers: { 'X-API-Key': env.KAPSO_API_KEY }, redirect: 'error', signal: AbortSignal.timeout(15000) });
        const data = await info.json().catch(() => ({}));
        const url = data.download_url || data.url || data.data?.download_url;
        if (!info.ok || !url) throw new Error(`media link unavailable (HTTP ${info.status})`);
        return await bytesFrom(url, fetchImpl, maxBytes);
      } catch (error) { lastError = error; }
    }
    if (/too large/.test(lastError.message)) break;
    await sleep(1000);
  }
  throw lastError;
}

// ── Prompts ─────────────────────────────────────────────────────────────────
const SHOP = 'REDOX DESIGNX, a Ghanaian clothing brand (T-shirts, hoodies, sweatshirts and more)';

function voicePrompt(names) {
  return [
    `You are listening to a WhatsApp voice note a customer sent to ${SHOP}. Customers speak English, Ghanaian Pidgin, Twi, Ga, Ewe or a mix.`,
    names.length ? `Our products (use these exact names when the customer means one): ${names.join('; ')}.` : '',
    'Return only JSON: {"heard": true or false, "language": "...", "transcript": "what they said, word for word", "english": "what they said as one clear message in plain English, exactly as if they had typed it to the shop (keep names, items, colours, sizes, numbers, places and order numbers)"}.',
    '"heard" is false only when there is no understandable speech (silence, noise, cut off).',
  ].filter(Boolean).join('\n');
}

function photoPrompt(catalogue, caption) {
  return [
    `A customer sent this photo on WhatsApp to ${SHOP}.`,
    caption ? `Their caption: "${String(caption).slice(0, 300)}"` : '',
    catalogue.length ? 'Our catalogue (name: colours):\n' + catalogue.map(c => '- ' + c).join('\n') : '',
    'Return only JSON: {"kind": "product" | "payment" | "other", "description": "one short sentence on what the photo shows, the way a shop assistant would say it", "match": "the exact catalogue name of the item shown, or empty", "colour": "the item colour, or empty", "confidence": 0 to 1, "alternatives": ["other catalogue names it could be"], "details": "for a payment or receipt screenshot: amount, date, transaction ID or reference, and recipient name and number exactly as shown; otherwise empty"}.',
    'kind is "product" for clothing or a design (ours or not), "payment" for a mobile money, bank or payment receipt or screenshot, "other" for anything else.',
    'Set match only when the item clearly is that catalogue product. Plain items that look alike (same cut and colour, different fabric weight) are not clear: leave match empty and list them in alternatives.',
  ].filter(Boolean).join('\n');
}

function parseJson(text) {
  const raw = String(text || '').trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
  try { return JSON.parse(raw); } catch { /* fall through */ }
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start >= 0 && end > start) { try { return JSON.parse(raw.slice(start, end + 1)); } catch { /* unreadable */ } }
  return null;
}

// ── The AI call, retried and raced ──────────────────────────────────────────
/**
 * Ask the media models until one gives a usable answer: up to `attempts` tries,
 * a second one starting when the first is slow (hedgeMs) or fails, the models
 * taking turns, everything inside the time budget. Resolves with
 * { ok: true, result, model, ms } or { ok: false, last, error }.
 */
export async function askMedia(settings, prompt, part, accept, { fetchImpl = fetch } = {}) {
  const { key, models, attempts, attemptMs, hedgeMs, budgetMs } = settings;
  const began = Date.now();
  const deadline = began + budgetMs;
  const winner = new AbortController();
  let started = 0, running = 0, last = null, lastError = null, fatal = false;

  async function call(model, ms) {
    const response = await fetchImpl(ENDPOINT, {
      method: 'POST', redirect: 'error', signal: AbortSignal.any([AbortSignal.timeout(ms), winner.signal]),
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
      body: JSON.stringify({ model, max_completion_tokens: 900, reasoning_effort: 'minimal', response_format: { type: 'json_object' },
        messages: [{ role: 'user', content: [{ type: 'text', text: prompt }, part] }] }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(`ModelFlare media HTTP ${response.status}${data?.error?.message ? ': ' + String(data.error.message).slice(0, 120) : ''}`), { status: response.status });
    return parseJson(data.choices?.[0]?.message?.content);
  }

  return new Promise(resolve => {
    let done = false;
    let timer;
    const finish = value => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      winner.abort();
      resolve(value);
    };
    const launch = () => {
      if (done) return;
      clearTimeout(timer);
      const left = deadline - Date.now();
      if (fatal || started >= attempts || left < 3000) { if (!running) finish({ ok: false, last, error: lastError }); return; }
      const model = models[started % models.length];
      started++;
      running++;
      call(model, Math.min(attemptMs, left)).then(result => {
        running--;
        if (result && accept(result)) return finish({ ok: true, result, model, ms: Date.now() - began });
        last = result || last;
        launch();
      }, error => {
        running--;
        if (done) return;
        lastError = error;
        // A wrong key will not fix itself.
        if ([401, 403].includes(error.status)) fatal = true;
        setTimeout(launch, error.status === 429 ? 2000 : 500);
      });
      // A slow try gets company: the next one starts after hedgeMs, two at most at once.
      timer = setTimeout(() => { if (running < 2) launch(); }, hedgeMs);
    };
    launch();
  });
}

const dataUrl = (mime, bytes) => `data:${mime};base64,${bytes.toString('base64')}`;
const AUDIO_EXT = { 'audio/ogg': 'ogg', 'audio/opus': 'opus', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/amr': 'amr', 'audio/wav': 'wav', 'audio/webm': 'webm' };

/**
 * A reader for customer media. Returns async (kind, file, { caption }) =>
 *   voice: { ok: true, kind: 'voice', text, transcript, language }
 *   photo: { ok: true, kind: 'photo', photo: { kind, description, match, colour, confidence, alternatives, details } }
 *   or { ok: false, reason: 'unclear' | 'failed' | 'off', error }.
 * Null when no media key is configured.
 */
export function createMediaReader({ env = process.env, config, fetchImpl = fetch, shelf } = {}) {
  const settings = mediaSettings(env);
  if (!settings) return null;
  const loadShelf = shelf || (() => liveShelf(config));
  async function catalogue() {
    try {
      const { products = [] } = await loadShelf();
      return products.slice(0, 80).map(p => {
        const colours = [...new Set((p.stock || []).map(s => s[0]).filter(Boolean))];
        return { name: String(p.name || '').trim(), line: `${String(p.name || '').trim()}: ${colours.join(', ') || 'sold out'}` };
      }).filter(p => p.name);
    } catch { return []; }
  }

  return async function read(kind, file, { caption = '' } = {}) {
    const began = Date.now();
    let media;
    try { media = await downloadMedia(file, env, { fetchImpl, maxBytes: settings.maxBytes }); }
    catch (error) { console.warn('[media] could not download a', kind, '-', error.message); return { ok: false, reason: 'failed', error }; }
    const mime = String(file?.mime || '').split(';')[0].trim() || media.mime || (kind === 'voice' ? 'audio/ogg' : 'image/jpeg');
    const items = await catalogue();
    let out;
    if (kind === 'voice') {
      const part = { type: 'file', file: { filename: 'voice.' + (AUDIO_EXT[mime] || 'ogg'), file_data: dataUrl(mime, media.bytes) } };
      out = await askMedia(settings, voicePrompt(items.map(i => i.name)), part, r => r.heard === true && !!String(r.english || r.transcript || '').trim(), { fetchImpl });
      if (out.ok) {
        console.log(`[media] voice note understood in ${Math.round(out.ms / 1000)}s by ${out.model}`);
        const text = String(out.result.english || out.result.transcript).trim().slice(0, 1500);
        return { ok: true, kind: 'voice', text, transcript: String(out.result.transcript || '').slice(0, 1500), language: String(out.result.language || '').slice(0, 40) };
      }
    } else {
      const part = { type: 'image_url', image_url: { url: dataUrl(mime.startsWith('image/') ? mime : 'image/jpeg', media.bytes) } };
      out = await askMedia(settings, photoPrompt(items.map(i => i.line), caption), part, r => !!String(r.description || '').trim(), { fetchImpl });
      if (out.ok) {
        console.log(`[media] photo understood in ${Math.round(out.ms / 1000)}s by ${out.model}`);
        const r = out.result;
        // A match must be a real catalogue name, never something the model made up.
        const real = name => items.find(i => i.name.toLowerCase() === String(name || '').trim().toLowerCase())?.name || '';
        return { ok: true, kind: 'photo', photo: {
          kind: ['product', 'payment', 'other'].includes(r.kind) ? r.kind : 'other',
          description: String(r.description).trim().slice(0, 300),
          match: real(r.match), colour: String(r.colour || r.color || '').trim().slice(0, 40),
          confidence: clamp(Number(r.confidence) || 0, 0, 1),
          alternatives: (Array.isArray(r.alternatives) ? r.alternatives : []).map(real).filter(Boolean).slice(0, 4),
          details: String(r.details || '').trim().slice(0, 400),
        } };
      }
    }
    const unclear = kind === 'voice' && out.last && out.last.heard === false;
    console.warn(`[media] could not understand a ${kind} after ${Math.round((Date.now() - began) / 1000)}s:`, unclear ? 'no clear speech' : out.error?.message || 'no usable answer');
    return { ok: false, reason: unclear ? 'unclear' : 'failed', error: out.error };
  };
}

/** What a photo shows, as one line the assistant reads like a message: "(photo) …". */
export function photoText(photo, caption = '') {
  const said = String(caption || '').trim();
  let seen;
  if (photo.kind === 'product' && photo.match && photo.confidence >= 0.6 && !photo.alternatives.length) {
    seen = `(photo) Our ${photo.match}${photo.colour ? ' in ' + photo.colour : ''}.`;
  } else if (photo.kind === 'product' && (photo.match || photo.alternatives.length)) {
    const options = [...new Set([photo.match, ...photo.alternatives].filter(Boolean))];
    seen = `(photo) ${photo.description} It looks like ${options.join(' or ')}${photo.colour ? ' in ' + photo.colour : ''}, not certain which: ask them.`;
  } else if (photo.kind === 'product') {
    seen = `(photo) ${photo.description} Not one of our catalogue items as far as we can see.`;
  } else {
    seen = `(photo) ${photo.description}`;
  }
  return said ? `${said}\n${seen}` : seen;
}
