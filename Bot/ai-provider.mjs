import { BotError, describeError } from './errors.mjs';
import { KNOWN_ACTIONS, parseAction, plainReply } from './smart.mjs';

const SYSTEM_PROMPT = `You are the REDOXDESIGNX admin shopping assistant. Write short, friendly customer-ready replies in plain English. Use live store facts and approved policies only. Ask for missing choices. Never invent stock, prices, policies, payment verification or completed actions. You are AI; be honest if asked. Store information follows:\n`;

const lastResults = new Map();
function routes(env) {
  // AI_PROVIDER=modelflare: ModelFlare alone. No other AI service is ever called.
  if (env.AI_PROVIDER?.toLowerCase() === 'modelflare') {
    if (!env.MODELFLARE_API_KEY) return [];
    const main = { label: 'ModelFlare', provider: 'modelflare', key: env.MODELFLARE_API_KEY, model: env.MODELFLARE_MODEL || 'deepseek-v4.1-flash' };
    // The second ModelFlare key (the one for voice notes and photos) also answers when the first is slow
    // or failing: a fast Gemini model, still on ModelFlare. MODELFLARE_BACKUP_MODEL=off turns it off.
    const backupKey = String(env.MODELFLARE_BACKUP_KEY || env.MODELFLARE_MEDIA_KEY || '').trim();
    const backupModel = String(env.MODELFLARE_BACKUP_MODEL ?? 'gemini-3.5-flash-lite').trim();
    const backup = backupKey && backupModel && backupModel !== 'off' && (backupKey !== main.key || backupModel !== main.model)
      ? [{ label: 'ModelFlare backup', provider: 'modelflare', key: backupKey, model: backupModel }] : [];
    return [main, ...backup];
  }
  const entries = env.AI_PROVIDER?.toLowerCase() === 'claude'
    ? [['Claude', 'claude', env.ANTHROPIC_API_KEY, env.AI_MODEL]]
    : [['Gemini', 'gemini', env.GEMINI_API_KEY, env.AI_MODEL],
       ['Gemini backup', 'gemini', env.GEMINI_BACKUP_API_KEY, env.AI_BACKUP_MODEL || env.AI_MODEL]];
  if (env.AI_BACKUP_MODEL && entries.length === 2) entries.reverse();
  entries.push(['ModelFlare', 'modelflare', env.MODELFLARE_API_KEY, env.MODELFLARE_MODEL || 'deepseek-v4.1-flash']);
  if (env.AI_PREFERRED === 'modelflare') entries.unshift(entries.pop());
  if (env.MODELFLARE_CLAUDE_MODEL) {
    entries.unshift(['Claude via ModelFlare', 'modelflare', env.MODELFLARE_CLAUDE_KEY || env.MODELFLARE_API_KEY, env.MODELFLARE_CLAUDE_MODEL]);
    if (!env.AI_BACKUP_MODEL) entries.splice(1, 0, entries.pop());
  }
  return entries.filter(([, , key, model]) => key && model).map(([label, provider, key, model]) => ({label, provider, key, model}));
}

export function configuredModels(env = process.env) {
  return routes(env).map(({ label, model }) => ({ label, model }));
}

export function aiStatus(env = process.env) {
  return routes(env).map(({ label, model }) => {
    return label + ' - ' + model + ' - ' + (lastResults.get(label) || 'configured');
  }).join('\n');
}

/** Longest one AI call may take before it is retried (or the next provider gets its turn). */
const attemptTimeoutMs = env => Math.max(3000, Number(env.AI_TIMEOUT_MS) || 15000);
/** How long the first provider has alone before the next one is asked as well (0 = one at a time). */
const hedgeDelayMs = env => (env.AI_HEDGE_MS === undefined || env.AI_HEDGE_MS === '' ? 6000 : Math.max(0, Number(env.AI_HEDGE_MS) || 0));
/** ModelFlare's thinking effort. "minimal" answers about twice as fast with a third of the output tokens. */
const modelflareReasoning = env => { const v = String(env.MODELFLARE_REASONING ?? 'minimal').trim().toLowerCase(); return v === 'off' ? '' : v; };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// Facts that rarely change ride in the system prompt, so the provider can reuse (cache) it and the
// chat history behind it. The live data for this one message travels with the message itself.
const STABLE_KEYS = new Set(['ownerInstructions', 'policies', 'shopFacts', 'shopStyle', 'supportContact', 'shop', 'sizeGuide', 'contact', 'tracking']);
export function splitContext(context = {}) {
  const stable = {}, live = {};
  for (const [k, v] of Object.entries(context || {})) if (v !== undefined) (STABLE_KEYS.has(k) ? stable : live)[k] = v;
  return { stable, live };
}
const FORMAT_REMINDER = 'OUTPUT FORMAT: exactly one JSON object and nothing else, for example {"action":"reply","reply":"..."}';

async function generateAttempt({ message, history = [], storeContext, systemPrompt, fetchImpl = fetch, lenient = false, maxTokens = 1200, abort, timeoutMs = 15000, format = 'action', reasoning = '' }, {provider, model, key}) {
  // Only role and text go to a provider; chats carry extra markers (such as staff) for the bot itself.
  history = history.slice(-30).map(({ role, content }) => ({ role, content: String(content ?? '').slice(0, 1500) }));
  // format 'json': the caller's own JSON shape (the learner), not a chat action.
  const dataMode = format === 'json';
  const jsonMode = Boolean(systemPrompt);
  let system, prompt = message;
  if (dataMode) system = `${systemPrompt}${storeContext ? '\n' + JSON.stringify(storeContext) : ''}`;
  else {
    const { stable, live } = splitContext(storeContext);
    system = `${systemPrompt || SYSTEM_PROMPT}${JSON.stringify(stable)}`;
    // Weak models follow what they read last: the live data, the message, then the format.
    const data = Object.keys(live).length ? `LIVE DATA for this message: ${JSON.stringify(live)}\n\nMESSAGE: ` : '';
    prompt = `${data}${message}${jsonMode ? '\n\n' + FORMAT_REMINDER : ''}`;
  }
  // Cut off a hung provider, or one whose answer is no longer needed because another won.
  const timeout = abort ? AbortSignal.any([AbortSignal.timeout(timeoutMs), abort]) : AbortSignal.timeout(timeoutMs);
  let response;
  let reply;

  if (provider === 'modelflare') {
    response = await fetchImpl('https://modelflare.dev/v1/chat/completions', {
      method: 'POST', signal: timeout, redirect: 'error',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
      // Its thinking counts toward the cap, and a cut-off reply costs a whole second call: leave room.
      body: JSON.stringify({ model, max_completion_tokens: Math.max(maxTokens, 1000),
        messages: [{role: 'system', content: system}, ...history, {role: 'user', content: prompt}],
        ...(reasoning ? { reasoning_effort: reasoning } : {}),
        ...(jsonMode ? { response_format: { type: 'json_object' } } : {}) })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw providerError(response, data, 'ModelFlare');
    if (data.choices?.[0]?.finish_reason === 'length') throw new BotError('AI_TRUNCATED', 'Reply cut short. Send /retry.');
    reply = data.choices?.[0]?.message?.content;
  } else if (provider === 'claude') {
    response = await fetchImpl('https://api.anthropic.com/v1/messages', {
      method: 'POST', signal: timeout,
      headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model, max_tokens: maxTokens, system, messages: [...history, { role: 'user', content: prompt }] }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw providerError(response, data, 'Claude');
    if (data.stop_reason === 'max_tokens') throw new BotError('AI_TRUNCATED', 'The AI reply was incomplete. Send /retry.');
    reply = data.content?.filter(part => part.type === 'text').map(part => part.text).join('\n');
  } else {
    response = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST', signal: timeout,
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [...history, { role: 'user', content: prompt }].map(item => ({ role: item.role === 'assistant' ? 'model' : 'user', parts: [{ text: typeof item.content === 'string' ? item.content : item.content.map(part => part.text || '').join('') }] })),
        generationConfig: { maxOutputTokens: 2200, ...(['gemini-4-hydrogen', 'gemini-3.8-flash'].includes(model) ? { thinkingConfig: { thinkingLevel: 'low' } } : {}), ...(model === 'gemini-3.1-flash-lite' ? { thinkingConfig: { thinkingLevel: 'minimal' } } : {}), temperature: 0.2, ...(jsonMode ? { responseMimeType: 'application/json' } : {}) },
      }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw providerError(response, data, 'Gemini');
    if (data.candidates?.[0]?.finishReason === 'MAX_TOKENS') throw new BotError('AI_TRUNCATED', 'The AI reply was incomplete. Send /retry.');
    reply = data.candidates?.[0]?.content?.parts?.filter(part => !part.thought).map(part => part.text || '').join('\n');
  }
  const cleaned = String(reply || '').trim();
  if (!cleaned) throw new BotError('AI_EMPTY', 'The AI returned no reply. Your details are kept. Send /retry.');
  if (dataMode) {
    const body = cleaned.replace(/^```(?:json)?\s*|\s*```$/g, '');
    try { return JSON.stringify(JSON.parse(body.slice(body.indexOf('{'), body.lastIndexOf('}') + 1))); }
    catch { throw new BotError('AI_JSON', 'The AI returned unreadable data.'); }
  }
  if (systemPrompt) {
    // Small models wrap JSON in prose or fences, or rename keys. Repair that
    // here so only genuinely unusable output costs a retry.
    const action = parseAction(cleaned);
    if (action && KNOWN_ACTIONS.has(action.action)) return JSON.stringify(action);
    // Some models (DeepSeek on ModelFlare) ignore JSON mode and still write a good
    // answer. After one JSON retry, use that answer instead of failing over.
    const plain = lenient && plainReply(cleaned);
    if (plain) return JSON.stringify({ action: 'reply', reply: plain });
    throw new BotError('AI_JSON', 'The AI response was incomplete. Send /retry.');
  }
  return cleaned;
}


function providerError(response, data, provider) {
  const details = data.error?.details || [];
  const daily = details.some(d => d.violations?.some(v => /PerDay|daily/i.test(v.quotaId || '')));
  const retrySeconds = Number.parseFloat(details.find(d => d['@type']?.endsWith('RetryInfo'))?.retryDelay || response.headers?.get('retry-after') || '2');
  if (response.status === 429 && (daily || retrySeconds > 120)) return new BotError('AI_DAILY_QUOTA', `${provider}'s quota is used up. Enable quota/billing, choose an available model, or wait for its reset. Your details are kept; then send /retry.`, retrySeconds);
  if (response.status === 429) return new BotError('AI_RATE_LIMIT', `${provider} is busy. Wait a moment, then send /retry.`, retrySeconds);
  if (response.status === 403 && /no access to model/i.test(data.error?.message || '')) return new BotError('AI_ACCESS', provider + ' does not allow this model.');
  if ([401, 403].includes(response.status)) return new BotError('AI_AUTH', `${provider} rejected the API key or access. Check the AI key on the bot service, then send /retry.`);
  if (response.status === 404) return new BotError('AI_MODEL', `${provider} could not find AI_MODEL. Check the model name, then send /retry.`);
  if (response.status >= 500) return new BotError('AI_UNAVAILABLE', `${provider} is temporarily unavailable. Send /retry.`);
  return new BotError('AI_REQUEST', `${provider} could not accept the request (${response.status}). Check the model configuration, then send /retry.`);
}

export async function generateReply(args) {
  const env = args.env || process.env;
  const configured = routes(env);
  if (!configured.length) throw new BotError('AI_CONFIG', 'No AI configured.');
  const failures = [];
  // Prefer a healthy route over one that failed. No local lockout or cached errors.
  const states = env === process.env ? lastResults : new Map();
  const failed = route => states.has(route.label) && states.get(route.label) !== 'OK';
  configured.sort((a, b) => Number(failed(a)) - Number(failed(b)));
  const winner = new AbortController();
  const timeoutMs = attemptTimeoutMs(env);
  // The caller's time budget (a customer waiting on WhatsApp). No retry starts once it is spent.
  const deadline = Number.isFinite(args.deadline) ? args.deadline : Infinity;
  // With one AI there is nowhere else to go: a slow, busy or failed call is simply tried again,
  // up to AI_ATTEMPTS times (5) while the caller's time budget lasts. ModelFlare with its backup key
  // keeps trying both (3 each, racing); other providers move on to the next after a failure.
  const attempts = Math.min(8, Math.max(1, Number(env.AI_ATTEMPTS) || 5));
  const persistent = configured.every(route => route.provider === 'modelflare');
  const single = configured.length === 1 || persistent;
  const maxAttempts = configured.length === 1 ? attempts : persistent ? Math.ceil(attempts / 2) + 1 : 2;
  const reasoning = modelflareReasoning(env);
  const FORMAT = new Set(['AI_JSON', 'AI_EMPTY', 'AI_TRUNCATED']);
  const TRANSIENT = new Set(['AI_UNAVAILABLE', 'TIMEOUT', 'CONNECTION', 'AI_RATE_LIMIT']);

  // One provider, retried for a malformed reply (and, when it is the only AI, for a slow or busy one).
  // Resolves with the reply, or with null once it gave up.
  async function tryRoute(route) {
    let lastCode = '';
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const left = deadline - Date.now();
      if (left < 2000) {
        failures.push({ label: route.label, error: new BotError('AI_SLOW', 'The AI took too long.'), code: 'TIMEOUT' });
        return null;
      }
      try {
        const input = FORMAT.has(lastCode) && args.systemPrompt ? {
          ...args, lenient: true, systemPrompt: 'Respond with exactly one JSON action. No commentary or code fences.\n' + args.systemPrompt
        } : args;
        const reply = await generateAttempt({ ...input, abort: winner.signal, timeoutMs: Math.min(timeoutMs, left), reasoning: route.provider === 'modelflare' ? reasoning : '' }, route);
        states.set(route.label, 'OK');
        return reply;
      } catch (error) {
        // Stopped because another provider already answered: not this provider's fault.
        if (winner.signal.aborted) return null;
        const code = error.name === 'TimeoutError' ? 'TIMEOUT' : error.code || 'CONNECTION';
        lastCode = code;
        states.set(route.label, code);
        console.warn('[AI]', route.label, code, code === 'CONNECTION' ? describeError(error) : '', `(attempt ${attempt + 1})`);
        if (attempt + 1 < maxAttempts && (FORMAT.has(code) || (single && TRANSIENT.has(code)))) {
          // Busy: wait as long as the provider asks (briefly); otherwise a short pause, then again.
          const pause = code === 'AI_RATE_LIMIT' ? Math.min(4000, Math.max(500, (error.retryAfter || 1) * 1000)) : 300 * (attempt + 1);
          if (deadline - Date.now() > pause + 2000) { await sleep(pause); continue; }
        }
        failures.push({ label: route.label, error, code });
        return null;
      }
    }
    return null;
  }

  // Providers go in order. A failure moves straight to the next one; a slow
  // provider gets company after the hedge delay, and the first good answer wins.
  const hedgeMs = hedgeDelayMs(env);
  const answer = await new Promise(resolve => {
    const queue = [...configured];
    let running = 0;
    let settled = false;
    let timer;
    const finish = value => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (value !== null) winner.abort();
      resolve(value);
    };
    const launch = () => {
      const route = queue.shift();
      if (!route) return false;
      running++;
      tryRoute(route).then(reply => {
        running--;
        if (reply !== null) return finish(reply);
        if (!settled && !launch() && running === 0) finish(null);
      });
      return true;
    };
    const hedge = () => {
      if (settled || !launch()) return;
      timer = setTimeout(hedge, hedgeMs);
    };
    launch();
    if (hedgeMs > 0 && queue.length) timer = setTimeout(hedge, hedgeMs);
  });
  if (answer !== null) return answer;
  if (failures.length === 1) throw failures[0].error;
  const reasons = new Set(failures.map(f => ({
    AI_ACCESS: 'model access denied', AI_AUTH: 'access denied', AI_DAILY_QUOTA: 'daily quota used',
    AI_RATE_LIMIT: 'provider limit', AI_JSON: 'invalid reply', AI_TRUNCATED: 'short reply',
    AI_EMPTY: 'empty reply', TIMEOUT: 'timeout'
  })[f.code] || 'service unavailable'));
  throw new BotError('AI_FAILED', 'No provider answered (' + [...reasons].join(', ') + '). Details saved. Use /ai for status.');
}
