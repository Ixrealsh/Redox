// The website's admin panel talks to the bot here: send a WhatsApp message as the
// shop, hand a chat back to the bot, reload what the team taught it, read status.
//
// Every request is signed with STORE_BOT_SECRET (already shared by the website
// and the bot): HMAC-SHA256 of "<time>.<body>", sent with the time in ms. Old
// requests and replays are refused, so a captured request cannot be reused.
import { customerId, isCustomer } from './customer-id.mjs';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { aiStatus } from './ai-provider.mjs';
import { describeError } from './errors.mjs';

export const ADMIN_PATH = '/admin/api';
const WINDOW_MS = 5 * 60000;
const MAX_BODY = 64 * 1024;

export function signAdminRequest(secret, time, body) {
  return createHmac('sha256', secret).update(`${time}.${body}`).digest('hex');
}

/** Checks the signature and freshness. Returns an error message, or '' when the request is genuine. */
export function verifyAdminRequest(raw, headers, secret, { now = Date.now(), seen } = {}) {
  if (!secret || secret.length < 32) return 'not configured';
  const time = Number(headers['x-redox-time']);
  const sig = String(headers['x-redox-signature'] || '');
  if (!Number.isSafeInteger(time) || Math.abs(now - time) > WINDOW_MS) return 'expired';
  if (!/^[a-f0-9]{64}$/.test(sig)) return 'unsigned';
  const expected = Buffer.from(signAdminRequest(secret, time, raw.toString('utf8')), 'hex');
  if (!timingSafeEqual(Buffer.from(sig, 'hex'), expected)) return 'bad signature';
  if (seen) {
    if (seen.has(sig)) return 'replayed';
    seen.set(sig, time);
    for (const [key, at] of seen) if (now - at > WINDOW_MS) seen.delete(key); else break;
  }
  return '';
}

const phoneOf = customerId;
const fail = (status, error) => ({ status, body: { error } });

/** Runs one admin action. Never throws: errors come back as { status, body: { error } }. */
export async function runAdminAction(body, { whatsapp, brain, learner }) {
  const action = body?.action;
  try {
    if (action === 'status') {
      return { status: 200, body: {
        ok: true,
        whatsapp: whatsapp ? (({ numbers, lastWebhook, lastSendError, queued, chats }) => ({ enabled: true, numbers: numbers.length, lastWebhook, lastSendError, queued, chats }))(whatsapp.status()) : { enabled: false },
        brain: brain ? await brain.stats() : null,
        ai: aiStatus().split('\n').filter(Boolean),
      } };
    }
    if (action === 'sync') {
      if (!brain) return fail(503, 'The bot has no database connection, so it cannot load what you taught it.');
      await brain.reload();
      return { status: 200, body: { ok: true } };
    }
    if (action === 'learn') {
      if (!learner || !brain) return fail(503, 'Learning needs the database and WhatsApp on this bot.');
      return { status: 200, body: { ok: true, result: await learner.tick({ force: true }) } };
    }
    if (!whatsapp) return fail(503, 'WhatsApp is switched off on this bot (KAPSO_ENABLED is not true).');
    const phone = phoneOf(body.phone);
    if (!isCustomer(phone)) return fail(400, 'A WhatsApp number with country code is needed.');
    if (action === 'send') {
      const text = String(body.text || '').trim();
      if (!text || text.length > 4000) return fail(400, 'Write a message of up to 4000 characters.');
      const resume = body.resume === true || (body.resumeIfQuestion && whatsapp.chat(phone)?.questionId === Number(body.resumeIfQuestion));
      await whatsapp.sendTo(phone, text, { pause: !resume });
      if (resume) whatsapp.resume(phone);
      if (body.session) whatsapp.update(phone, body.session);
      return { status: 200, body: { ok: true, resumed: !!resume } };
    }
    if (action === 'resume' || action === 'pause') {
      const found = action === 'resume' ? whatsapp.resume(phone) : whatsapp.pause(phone);
      if (body.session && found) whatsapp.update(phone, body.session);
      return { status: 200, body: { ok: true, found } };
    }
    return fail(400, 'Unknown action.');
  } catch (error) {
    // WhatsApp refusals (24-hour window, no chat) are the admin's to know about, word for word.
    return fail(409, error?.message || describeError(error));
  }
}

/** HTTP handler for ADMIN_PATH. */
export function adminHandler({ secret, whatsapp, brain, learner, now = Date.now }) {
  const seen = new Map();
  return async (req, res) => {
    const reply = (status, body) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(body)); };
    if (req.method !== 'POST') return reply(405, { error: 'POST only' });
    const chunks = [];
    let length = 0;
    for await (const chunk of req) {
      if ((length += chunk.length) > MAX_BODY) return reply(413, { error: 'Too large' });
      chunks.push(chunk);
    }
    const raw = Buffer.concat(chunks);
    const problem = verifyAdminRequest(raw, req.headers, secret, { now: now(), seen });
    if (problem) return reply(problem === 'not configured' ? 503 : 401, { error: problem === 'not configured' ? 'STORE_BOT_SECRET is not set on the bot.' : 'Unauthorized' });
    let body;
    try { body = JSON.parse(raw.toString('utf8')); } catch { return reply(400, { error: 'Bad JSON' }); }
    const result = await runAdminAction(body, { whatsapp, brain, learner });
    reply(result.status, result.body);
  };
}

/** The bot's public base address (without the webhook path), if it has one. */
export function publicBaseUrl(env = process.env, webhook = '') {
  const explicit = String(env.BOT_PUBLIC_URL || '').trim().replace(/\/+$/, '');
  if (explicit) return explicit;
  return String(webhook || '').replace(/\/webhooks\/kapso\/?$/, '').replace(/\/+$/, '');
}
