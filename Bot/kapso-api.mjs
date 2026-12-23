// Kapso API client shared by the live bot, the setup CLI and startup checks.
// Docs: https://docs.kapso.ai/docs/whatsapp/send-messages/text
//       https://docs.kapso.ai/docs/platform/webhooks/overview

import { isUserId } from './customer-id.mjs';

export const GRAPH_VERSION = 'v24.0';
export const WEBHOOK_PATH = '/webhooks/kapso';
// "sent" lets the bot notice a person replying from the Business app or Kapso
// inbox; "failed" explains undelivered replies (24-hour window, sandbox, ...).
export const WEBHOOK_EVENTS = ['whatsapp.message.received', 'whatsapp.message.sent', 'whatsapp.message.failed'];
export const TEXT_LIMIT = 4096;

export class KapsoError extends Error {
  constructor(message, { status = 0, code, kind = 'REQUEST', retryable = false } = {}) {
    super(message);
    this.name = 'KapsoError';
    this.status = status;
    this.code = kind;
    this.kapsoCode = code;
    this.retryable = retryable;
  }
}

// KAPSO_BASE_URL may be https://api.kapso.ai or the WhatsApp proxy root.
export function apiRoot(env = process.env) {
  const root = String(env.KAPSO_BASE_URL || 'https://api.kapso.ai').trim().replace(/\/+$/, '').replace(/\/meta\/whatsapp(?:\/v[\d.]+)?$/, '');
  const url = new URL(root);
  if (url.protocol !== 'https:') throw new KapsoError('KAPSO_BASE_URL must use https.', { kind: 'CONFIG' });
  return url.origin + url.pathname.replace(/\/+$/, '');
}

// One or more phone number IDs, comma separated: the bot answers on each.
export function phoneNumberIds(env = process.env) {
  return [...new Set(String(env.KAPSO_PHONE_NUMBER_ID || '').split(',').map(s => s.trim()).filter(Boolean))];
}

export function classify(status, data) {
  const error = data?.error;
  const message = (typeof error === 'string' ? error : error?.message) || data?.message || `HTTP ${status}`;
  const code = typeof error === 'object' && error ? error.code ?? error.error_subcode : data?.code;
  const text = `${message} ${code ?? ''}`;
  const kind = status === 401 ? 'AUTH'
    : /131047|24.?hour|re-?engagement/i.test(text) ? 'WINDOW_CLOSED'
    : /sandbox/i.test(text) ? 'SANDBOX_SESSION'
    : /131026|not.*(?:on|a valid) whatsapp|undeliverable/i.test(text) ? 'NOT_ON_WHATSAPP'
    : status === 402 || /credits/i.test(text) ? 'CREDITS'
    : /outbound_in_flight/i.test(text) ? 'IN_FLIGHT'
    : status === 429 ? 'RATE_LIMIT'
    : status >= 500 ? 'UNAVAILABLE'
    : 'REQUEST';
  const hint = {
    AUTH: 'Kapso rejected the API key. Check KAPSO_API_KEY.',
    WINDOW_CLOSED: 'The customer has not messaged in the last 24 hours, so WhatsApp only allows a template. They need to message first.',
    SANDBOX_SESSION: 'This phone has no active sandbox session. In Kapso open WhatsApp → Sandbox → Add Test Number, then send the activation code from that phone.',
    NOT_ON_WHATSAPP: 'That number cannot receive WhatsApp messages.',
    CREDITS: 'The Kapso project is out of credits.',
  }[kind];
  return new KapsoError(hint ? `${hint} (Kapso: ${message})` : `Kapso ${status}: ${message}`, {
    status, code, kind, retryable: ['IN_FLIGHT', 'RATE_LIMIT', 'UNAVAILABLE'].includes(kind),
  });
}

export async function kapsoFetch(env, path, { method = 'GET', body, fetcher = fetch, timeout = 15000 } = {}) {
  if (!env.KAPSO_API_KEY) throw new KapsoError('Set KAPSO_API_KEY.', { kind: 'CONFIG' });
  const response = await fetcher(apiRoot(env) + path, {
    method, redirect: 'error', signal: AbortSignal.timeout(timeout),
    headers: { 'X-API-Key': env.KAPSO_API_KEY, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (response.status === 204) return null;
  const data = await response.json().catch(() => null);
  if (!response.ok) throw classify(response.status, data);
  return data;
}

const clip = (text, max) => { const t = String(text ?? '').trim(); return t.length > max ? t.slice(0, max - 1).trimEnd() + '…' : t; };

// message: a string, or { text, buttons:[{id,title}] (max 3) } or { text, list:{button, rows:[{id,title,description}]} }.
export function messageBody(to, message) {
  const base = { messaging_product: 'whatsapp', recipient_type: 'individual', ...(isUserId(to) ? { recipient: to } : { to }) };
  const text = typeof message === 'string' ? message : message?.text;
  if (message?.buttons?.length && text.length <= 1024) {
    return { ...base, type: 'interactive', interactive: { type: 'button', body: { text },
      action: { buttons: message.buttons.slice(0, 3).map(b => ({ type: 'reply', reply: { id: clip(b.id, 256), title: clip(b.title, 20) } })) } } };
  }
  if (message?.list?.rows?.length && text.length <= 1024) {
    return { ...base, type: 'interactive', interactive: { type: 'list', body: { text },
      action: { button: clip(message.list.button || 'Choose', 20), sections: [{ title: clip(message.list.title || 'Options', 24),
        rows: message.list.rows.slice(0, 10).map(r => ({ id: clip(r.id, 200), title: clip(r.title, 24), ...(r.description ? { description: clip(r.description, 72) } : {}) })) }] } } };
  }
  return { ...base, type: 'text', text: { body: text, preview_url: false } };
}

// Text version of buttons or a list, for clients that cannot show interactive messages.
export function plainText(message) {
  if (typeof message === 'string') return message;
  const options = message.buttons?.map(b => b.title) || message.list?.rows?.map((r, i) => `${i + 1}. ${r.title}${r.description ? ` — ${r.description}` : ''}`);
  if (!options?.length) return message.text;
  return message.list ? `${message.text}\n${options.join('\n')}` : `${message.text}\n(${options.join(' / ')})`;
}

export function splitText(text, limit = TEXT_LIMIT) {
  const chunks = [];
  let rest = String(text);
  while (rest.length > limit) {
    let end = rest.lastIndexOf('\n', limit);
    if (end < limit / 2) end = rest.lastIndexOf(' ', limit);
    if (end < limit / 2) end = limit;
    chunks.push(rest.slice(0, end).trimEnd());
    rest = rest.slice(end).trimStart();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

// Sends one WhatsApp message and returns its wamid.
export async function sendMessage(env, phoneNumberId, to, message, fetcher = fetch) {
  const data = await kapsoFetch(env, `/meta/whatsapp/${GRAPH_VERSION}/${phoneNumberId}/messages`, { method: 'POST', body: messageBody(to, message), fetcher });
  const id = data?.messages?.[0]?.id;
  if (!id) throw new KapsoError('Kapso accepted the request but returned no message id.', { kind: 'UNCONFIRMED' });
  return id;
}

// Blue ticks plus "typing…" while the reply is prepared. Best effort only.
export async function markRead(env, phoneNumberId, messageId, fetcher = fetch) {
  await kapsoFetch(env, `/meta/whatsapp/${GRAPH_VERSION}/${phoneNumberId}/messages`, { method: 'POST', fetcher, timeout: 8000,
    body: { messaging_product: 'whatsapp', status: 'read', message_id: messageId, typing_indicator: { type: 'text' } } });
}

export const listNumbers = async (env, fetcher) =>
  (await kapsoFetch(env, '/platform/v1/whatsapp/phone_numbers?per_page=100', { fetcher }))?.data || [];

export const listWebhooks = async (env, id, fetcher) =>
  (await kapsoFetch(env, `/platform/v1/whatsapp/phone_numbers/${id}/webhooks?per_page=100`, { fetcher }))?.data || [];

export const recentMessages = async (env, id, limit = 10, fetcher) =>
  (await kapsoFetch(env, `/platform/v1/whatsapp/messages?limit=${limit}&phone_number_id=${id}`, { fetcher }))?.data || [];

// One customer's latest messages on a number (both directions), newest first. Quick or nothing: it only adds context.
// Someone whose number is hidden is found by the conversation. (Kapso ignores filters it does not know and then returns
// other people's messages, so without a conversation there is nothing safe to ask for.)
export const conversationMessages = async (env, id, phone, limit = 20, fetcher, conversationId) => {
  if (isUserId(phone) && !conversationId) return [];
  const who = isUserId(phone) ? `conversation_id=${encodeURIComponent(conversationId)}` : `phone_number=${encodeURIComponent(phone)}`;
  const rows = (await kapsoFetch(env, `/platform/v1/whatsapp/messages?limit=${Number(limit) || 20}&phone_number_id=${encodeURIComponent(id)}&${who}`, { fetcher, timeout: 8000 }))?.data || [];
  return isUserId(phone) ? rows.filter(m => (m.from_user_id || m.to_user_id) === phone) : rows;
};

// The latest conversations on a number, newest first, with each person's name, @username, number or WhatsApp ID.
export const recentConversations = async (env, id, limit = 100, fetcher) =>
  (await kapsoFetch(env, `/platform/v1/whatsapp/conversations?per_page=${Number(limit) || 100}&phone_number_id=${encodeURIComponent(id)}`, { fetcher }))?.data || [];

export function webhookUrl(env = process.env) {
  const explicit = String(env.KAPSO_WEBHOOK_URL || '').trim();
  if (explicit) return explicit;
  // Render sets RENDER_EXTERNAL_URL for every web service.
  if (env.RENDER_EXTERNAL_URL) return env.RENDER_EXTERNAL_URL.replace(/\/+$/, '') + WEBHOOK_PATH;
  return '';
}

export function checkWebhookUrl(url) {
  let target;
  try { target = new URL(url); } catch { throw new KapsoError('KAPSO_WEBHOOK_URL is not a valid URL.', { kind: 'CONFIG' }); }
  if (target.protocol !== 'https:' || target.pathname !== WEBHOOK_PATH || target.search || target.hash) {
    throw new KapsoError(`Use https://YOUR-HOST${WEBHOOK_PATH} as the webhook URL.`, { kind: 'CONFIG' });
  }
  return target.href;
}

// Point exactly one active Kapso receiver of this number at this bot. A receiver
// already aimed at a /webhooks/kapso path (an old tunnel or host) is updated in
// place, duplicates of it are switched off, and unrelated receivers are left alone.
export async function ensureWebhook(env, phoneNumberId, url, fetcher) {
  url = checkWebhookUrl(url);
  const secret = env.KAPSO_WEBHOOK_SECRET;
  if (!(secret?.length >= 32)) throw new KapsoError('KAPSO_WEBHOOK_SECRET must be at least 32 characters.', { kind: 'CONFIG' });
  const hooks = await listWebhooks(env, phoneNumberId, fetcher);
  const ours = h => { try { return new URL(h.url).pathname === WEBHOOK_PATH; } catch { return false; } };
  const candidates = hooks.filter(h => h.url === url).concat(hooks.filter(h => h.url !== url && ours(h) && (h.kind || 'kapso') === 'kapso'));
  const settings = { url, events: WEBHOOK_EVENTS, secret_key: secret, payload_version: 'v2', active: true, buffer_enabled: false };
  const base = `/platform/v1/whatsapp/phone_numbers/${phoneNumberId}/webhooks`;
  let action = 'created';
  if (candidates.length) {
    await kapsoFetch(env, `${base}/${candidates[0].id}`, { method: 'PATCH', body: { whatsapp_webhook: settings }, fetcher });
    action = candidates[0].url === url ? 'updated' : 'moved';
    for (const extra of candidates.slice(1)) {
      if (extra.active !== false) await kapsoFetch(env, `${base}/${extra.id}`, { method: 'PATCH', body: { whatsapp_webhook: { active: false } }, fetcher });
    }
  } else {
    await kapsoFetch(env, base, { method: 'POST', body: { whatsapp_webhook: { kind: 'kapso', ...settings } }, fetcher });
  }
  const others = hooks.filter(h => !candidates.includes(h) && h.active !== false && (h.events || []).includes(WEBHOOK_EVENTS[0]));
  return { action, url, otherActiveReceivers: others.map(h => { try { return new URL(h.url).host; } catch { return 'unknown'; } }) };
}
