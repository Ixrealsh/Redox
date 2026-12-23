import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { askMedia, createMediaReader, downloadMedia, mediaSettings, photoText } from '../media.mjs';
import { openKapso } from '../kapso.mjs';
import { PAYMENT_THANKS } from '../whatsapp.mjs';

const MEDIA_ENV = { MODELFLARE_MEDIA_KEY: 'media-key', KAPSO_API_KEY: 'kapso-key' };
const json = (body, status = 200) => ({ ok: status < 400, status, headers: new Headers({ 'content-type': 'application/json' }), json: async () => body });
const reply = content => json({ choices: [{ message: { content: JSON.stringify(content) } }] });
const fileResponse = (bytes, type = 'audio/ogg') => ({ ok: true, status: 200, headers: new Headers({ 'content-type': type, 'content-length': String(bytes.length) }), arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) });
const fast = { ...mediaSettings(MEDIA_ENV), attemptMs: 5000, hedgeMs: 5000, budgetMs: 20000 };

test('media settings: off without a key; Gemini first with a lighter backup, five tries', () => {
  assert.equal(mediaSettings({}), null);
  const s = mediaSettings(MEDIA_ENV);
  assert.deepEqual(s.models, ['gemini-3.8-flash', 'gemini-3.5-flash-lite']);
  assert.equal(s.attempts, 5);
  assert.deepEqual(mediaSettings({ ...MEDIA_ENV, MODELFLARE_MEDIA_MODEL: 'gemini-4-neon', MODELFLARE_MEDIA_BACKUP: '' }).models, ['gemini-4-neon']);
});

test('a busy or failing media AI is tried again, models taking turns, until one understands', async () => {
  const models = [];
  let n = 0;
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    models.push(body.model);
    assert.equal(init.headers.authorization, 'Bearer media-key');
    assert.equal(body.reasoning_effort, 'minimal');
    n++;
    if (n === 1) return json({ error: { message: 'busy' } }, 503);
    if (n === 2) return reply({ heard: false });
    return reply({ heard: true, english: 'Do you have hoodies?' });
  };
  const out = await askMedia(fast, 'listen', { type: 'file' }, r => r.heard === true, { fetchImpl });
  assert.equal(out.ok, true);
  assert.equal(out.result.english, 'Do you have hoodies?');
  assert.deepEqual(models, ['gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-3.8-flash']);
});

test('a slow try gets company: the second model can win while the first still hangs', async () => {
  const fetchImpl = async (url, init) => {
    const { model } = JSON.parse(init.body);
    if (model === 'gemini-3.8-flash') return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
    return reply({ heard: true, english: 'Hello' });
  };
  const began = Date.now();
  const out = await askMedia({ ...fast, hedgeMs: 50 }, 'listen', { type: 'file' }, r => r.heard === true, { fetchImpl });
  assert.equal(out.ok, true);
  assert.equal(out.model, 'gemini-3.5-flash-lite');
  assert.ok(Date.now() - began < 2000);
});

test('five tries at most; a wrong key stops at once', async () => {
  let calls = 0;
  const out = await askMedia(fast, 'listen', { type: 'file' }, r => r.heard === true, { fetchImpl: async () => { calls++; return reply({ heard: false }); } });
  assert.equal(out.ok, false);
  assert.equal(out.last.heard, false);
  assert.equal(calls, 5);
  calls = 0;
  const denied = await askMedia(fast, 'listen', { type: 'file' }, () => true, { fetchImpl: async () => { calls++; return json({ error: { message: 'bad key' } }, 401); } });
  assert.equal(denied.ok, false);
  assert.equal(calls, 1);
  assert.equal(denied.error.status, 401);
});

test('the file is fetched from its link, or a fresh Kapso link; the API key never goes to the file host', async () => {
  const bytes = Buffer.from('OggS voice');
  const seen = [];
  const fetchImpl = async (url, init = {}) => {
    seen.push({ url, key: init.headers?.['X-API-Key'] });
    if (url === 'https://api.kapso.ai/media/expired') return json({}, 404);
    if (url.startsWith('https://api.kapso.ai/meta/whatsapp/v24.0/a1?phone_number_id=123')) return json({ download_url: 'https://files.example/a1' });
    if (url === 'https://files.example/a1' || url === 'https://api.kapso.ai/media/ok') return fileResponse(bytes);
    throw new Error('unexpected ' + url);
  };
  assert.equal((await downloadMedia({ url: 'https://api.kapso.ai/media/ok' }, MEDIA_ENV, { fetchImpl })).bytes.toString(), 'OggS voice');
  assert.equal(seen[0].key, undefined);
  const fresh = await downloadMedia({ url: 'https://api.kapso.ai/media/expired', id: 'a1', pid: '123' }, MEDIA_ENV, { fetchImpl });
  assert.equal(fresh.bytes.toString(), 'OggS voice');
  assert.equal(seen.find(s => s.url.includes('/meta/whatsapp/')).key, 'kapso-key');
  assert.equal(seen.find(s => s.url === 'https://files.example/a1').key, undefined);
  await assert.rejects(downloadMedia({ url: 'https://api.kapso.ai/media/ok' }, MEDIA_ENV, { fetchImpl, maxBytes: 3 }), /too large/);
});

const shelf = async () => ({ products: [
  { name: 'Summer Patch Tee', stock: [['Black', 'L', 2], ['White', 'M', 1]] },
  { name: '230gsm PLAIN TSHIRT', stock: [['Black', 'M', 4]] },
  { name: '300gsm PLAIN TSHIRT', stock: [['Black', 'L', 3]] },
] });

test('a voice note becomes what the customer said, in plain English, with our product names', async () => {
  let prompt, part;
  const fetchImpl = async (url, init) => {
    if (!init?.body) return fileResponse(Buffer.from('OggS'), 'audio/ogg');
    const body = JSON.parse(init.body);
    [{ text: prompt }, part] = body.messages[0].content;
    return reply({ heard: true, language: 'Pidgin', transcript: 'Abeg you get the summer patch tee for L?', english: 'Do you have the Summer Patch Tee in L?' });
  };
  const read = createMediaReader({ env: MEDIA_ENV, fetchImpl, shelf });
  const out = await read('voice', { url: 'https://api.kapso.ai/media/v1', mime: 'audio/ogg; codecs=opus' });
  assert.deepEqual(out, { ok: true, kind: 'voice', text: 'Do you have the Summer Patch Tee in L?', transcript: 'Abeg you get the summer patch tee for L?', language: 'Pidgin' });
  assert.match(prompt, /Summer Patch Tee; 230gsm PLAIN TSHIRT/);
  assert.equal(part.type, 'file');
  assert.equal(part.file.filename, 'voice.ogg');
  assert.match(part.file.file_data, /^data:audio\/ogg;base64,/);
  // Nothing anyone could make out.
  const silent = createMediaReader({ env: { ...MEDIA_ENV, MEDIA_BUDGET_MS: '20000' }, shelf, fetchImpl: async (url, init) => (init?.body ? reply({ heard: false }) : fileResponse(Buffer.from('OggS'))) });
  assert.deepEqual(await silent('voice', { url: 'https://api.kapso.ai/media/v2' }).then(r => [r.ok, r.reason]), [false, 'unclear']);
});

test('a photo is matched to the catalogue; look-alikes and made-up names are never passed off as a match', async () => {
  let answer;
  const fetchImpl = async (url, init) => (init?.body ? reply(answer) : fileResponse(Buffer.from('JPEG'), 'image/jpeg'));
  const read = createMediaReader({ env: MEDIA_ENV, fetchImpl, shelf });
  answer = { kind: 'product', description: 'A black tee with summer patches.', match: 'summer patch tee', colour: 'Black', confidence: 0.9, alternatives: [] };
  let out = await read('photo', { url: 'https://api.kapso.ai/media/p1' });
  assert.equal(out.photo.match, 'Summer Patch Tee');
  assert.equal(photoText(out.photo), '(photo) Our Summer Patch Tee in Black.');
  assert.equal(photoText(out.photo, 'this one in L'), 'this one in L\n(photo) Our Summer Patch Tee in Black.');
  answer = { kind: 'product', description: 'A plain black T-shirt.', match: '', colour: 'Black', confidence: 0.45, alternatives: ['230gsm PLAIN TSHIRT', '300gsm PLAIN TSHIRT', 'Gold Edition Tee'] };
  out = await read('photo', { url: 'https://api.kapso.ai/media/p2' });
  assert.deepEqual(out.photo.alternatives, ['230gsm PLAIN TSHIRT', '300gsm PLAIN TSHIRT']);
  assert.match(photoText(out.photo), /230gsm PLAIN TSHIRT or 300gsm PLAIN TSHIRT in Black, not certain which: ask them/);
  answer = { kind: 'payment', description: 'A MoMo receipt.', details: 'GHS 250 to REDOX, ID 12345' };
  out = await read('photo', { url: 'https://api.kapso.ai/media/p3' });
  assert.equal(out.photo.kind, 'payment');
  assert.equal(out.photo.details, 'GHS 250 to REDOX, ID 12345');
});

// ── In the WhatsApp worker ──────────────────────────────────────────────────
const env = { KAPSO_PHONE_NUMBER_ID: '123456789', KAPSO_STATE_FILE: ':memory:', KAPSO_API_KEY: 'test', KAPSO_WEBHOOK_SECRET: 's'.repeat(32) };
const config = { botSecret: 'k'.repeat(32), storeUrl: 'https://example.org' };
const from = '233240000000';
const now = Date.now();
const media = (id, type, extra = {}) => ({ phone_number_id: env.KAPSO_PHONE_NUMBER_ID, message: { id, from, timestamp: Math.floor(now / 1000), type,
  [type]: { id: 'm-' + id, mime_type: type === 'audio' ? 'audio/ogg; codecs=opus' : 'image/jpeg', ...extra }, kapso: { direction: 'inbound', media_url: 'https://api.kapso.ai/media/' + id } } });
const text = (id, body) => ({ phone_number_id: env.KAPSO_PHONE_NUMBER_ID, message: { id, from, timestamp: Math.floor(now / 1000), type: 'text', text: { body }, kapso: { direction: 'inbound' } } });
function post(bot, body, type = 'received') {
  const raw = Buffer.from(JSON.stringify(body));
  return bot.accept(raw, { 'x-webhook-event': 'whatsapp.message.' + type, 'x-webhook-signature': createHmac('sha256', env.KAPSO_WEBHOOK_SECRET).update(raw).digest('hex') });
}
function setup(readMedia, options = {}) {
  const sent = [], asked = [], alerts = [], reads = [];
  const bot = openKapso(config, env, { now: () => now, debounceMs: 0, staffWaitMs: 0, markRead: async () => {}, reminders: false, notify: async a => alerts.push(a),
    readMedia: async (...args) => { reads.push(args); return readMedia(...args); },
    answer: async ({ text: said }) => { asked.push(said); return 'Reply to ' + said; },
    send: async (_, to, msg) => { sent.push(typeof msg === 'string' ? msg : msg.text); return 'out-' + sent.length; }, ...options });
  return { bot, sent, asked, alerts, reads };
}

test('a voice note is answered like a typed message, and the chat shows it was a voice note', async () => {
  const t = setup(async kind => (kind === 'voice' ? { ok: true, kind: 'voice', text: 'Do you have hoodies in L?' } : { ok: false }));
  post(t.bot, media('v1', 'audio', { voice: true }));
  await t.bot.idle();
  assert.deepEqual(t.asked, ['Do you have hoodies in L?']);
  assert.equal(t.sent.at(-1), 'Reply to Do you have hoodies in L?');
  assert.equal(t.bot.chat(from).history[0].content, '(voice note) Do you have hoodies in L?');
  // The file details reach the reader, with the number it came in on.
  assert.deepEqual(t.reads[0].slice(0, 2), ['voice', { url: 'https://api.kapso.ai/media/v1', id: 'm-v1', mime: 'audio/ogg; codecs=opus', pid: '123456789' }]);
  await t.bot.close();
});

test('a product photo with a caption: the bot knows what it shows and what they asked', async () => {
  const t = setup(async () => ({ ok: true, kind: 'photo', photo: { kind: 'product', description: 'A black tee.', match: 'Summer Patch Tee', colour: 'Black', confidence: 0.9, alternatives: [], details: '' } }));
  post(t.bot, media('p1', 'image', { caption: 'how much is this in L?' }));
  await t.bot.idle();
  assert.deepEqual(t.asked, ['how much is this in L?\n(photo) Our Summer Patch Tee in Black.']);
  assert.equal(t.sent.length, 1);
  await t.bot.close();
});

test('a voice note nobody can make out: no "send it again", the team is told and the bot waits for them', async () => {
  const t = setup(async () => ({ ok: false, reason: 'unclear' }));
  post(t.bot, media('v2', 'audio', { voice: true }));
  await t.bot.idle();
  assert.equal(t.sent.length, 0);
  assert.deepEqual(t.asked, []);
  assert.match(t.bot.chat(from).waitTeam.note, /voice note the bot could not make out/);
  assert.equal(t.alerts.at(-1).kind, 'attention');
  // Kapso's own transcript still rescues it when there is one.
  const k = setup(async () => ({ ok: false, reason: 'failed' }));
  const note = media('v3', 'audio', { voice: true });
  note.message.kapso.transcript = { text: 'Do you deliver to Tema?', confidence: 0.8 };
  post(k.bot, note);
  await k.bot.idle();
  assert.deepEqual(k.asked, ['Do you deliver to Tema?']);
  await t.bot.close();
  await k.bot.close();
});

test('a video or document goes to the team quietly; no media AI set up does the same for photos', async () => {
  const t = setup(async () => ({ ok: true, kind: 'voice', text: 'x' }));
  post(t.bot, media('d1', 'video'));
  await t.bot.idle();
  assert.equal(t.sent.length, 0);
  assert.equal(t.reads.length, 0);
  assert.match(t.bot.chat(from).waitTeam.note, /video/);
  await t.bot.close();
  const off = openKapso(config, env, { now: () => now, debounceMs: 0, staffWaitMs: 0, markRead: async () => {}, reminders: false, readMedia: null, send: async () => { throw new Error('must not send'); } });
  post(off, media('p9', 'image'));
  await off.idle();
  assert.match(off.chat(from).waitTeam.note, /photo the bot could not open/);
  await off.close();
});

test('payment screenshots: thanks and the details for the team while we wait for payment; otherwise a person checks it', async () => {
  const receipt = { ok: true, kind: 'photo', photo: { kind: 'payment', description: 'A MoMo receipt.', match: '', colour: '', confidence: 0.9, alternatives: [], details: 'GHS 250 to REDOX, ID 998877' } };
  const t = setup(async () => receipt);
  post(t.bot, text('t1', 'hi'));
  await t.bot.idle();
  t.bot.update(from, { awaitingPayment: 7 });
  post(t.bot, media('p2', 'image'));
  await t.bot.idle();
  assert.equal(t.sent.at(-1), PAYMENT_THANKS);
  const paid = t.alerts.find(a => a.kind === 'payment');
  assert.match(paid.text, /GHS 250 to REDOX, ID 998877/);
  await t.bot.close();

  const u = setup(async () => receipt);
  post(u.bot, media('p3', 'image'));
  await u.bot.idle();
  assert.match(u.sent.at(-1), /check the payment and confirm it/);
  assert.equal(u.bot.chat(from).paused, true);
  assert.match(u.alerts.find(a => a.kind === 'attention').text, /Payment screenshot to check: GHS 250/);
  await u.bot.close();
});

