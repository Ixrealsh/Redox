import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { customerReply, handoff as teamHandoff, PAYMENT_THANKS, paymentMessage } from './whatsapp.mjs';
import { staffInstruction } from './staff-orders.mjs';
import { createMediaReader, photoText } from './media.mjs';
import { KapsoError, markRead as kapsoMarkRead, phoneNumberIds, plainText, sendMessage, splitText } from './kapso-api.mjs';
import { describeError } from './errors.mjs';
import { chatText, typingTime } from './voice.mjs';
import { attendance, quietFor } from './attend.mjs';
import { cleanUsername, customerId, handleOf, isCustomer, isUserId } from './customer-id.mjs';
import { storeRequest, summarizeChat } from './assistant.mjs';
import { chatSignal, plainSignal } from './signals.mjs';

const HOUR = 3600000;
const DAY = 24 * HOUR;
// A WhatsApp Business app message this soon after the customer's is the app's automatic reply, not a person.
const AUTO_REPLY_MS = 8000;
// A team member wrote within this long: they are chatting right now, so the bot gives them a moment to answer first.
const STAFF_ACTIVE_MS = 5 * 60000;
// Chats the bot does not attend to. A team member who wrote within this long is attending to the customer: they
// get this long to answer before anyone is alerted.
const ATTENDING_MS = 10 * 60000;
// The same person is not reported again for the same thing within this long.
const TOLD_MS = 3 * HOUR;
const RECEIVED = 'whatsapp.message.received';
const SENT = 'whatsapp.message.sent';
const FAILED = 'whatsapp.message.failed';
const digits = /^\d{7,15}$/;
const RESUME = /^\/?(?:resume|bot|start bot)[.!]?$/i;
const onlyDigits = value => String(value ?? '').replace(/\D/g, '');
// What a chat keeps while the team is attending it, and forgets once the bot has it back.
const TEAM_FIELDS = ['hold', 'pausedAt', 'pauseReason', 'staffReplied', 'reminded', 'attentionNote', 'questionId', 'orderPending', 'waitTeam', 'asking', 'askNow', 'watch', 'told'];
export const maskPhone = phone => String(phone || '').replace(/\d(?=\d{4})/g, '•');
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Back-compatible helper: one text from the first configured number.
export async function sendText(env, to, text, fetcher = fetch) {
  return sendMessage(env, phoneNumberIds(env)[0], to, text, fetcher);
}

// The customer's new messages go before any team reply written after them, so the chat reads in order.
// seq is the message's place in the bot's inbox table: it orders messages exactly, even within one millisecond.
function withTurns(history = [], turns, lastSeq) {
  let at = history.length;
  while (at > 0 && history[at - 1].staff && (history[at - 1].seq || 0) > lastSeq) at--;
  return [...history.slice(0, at), ...turns, ...history.slice(at)].slice(-30);
}

const MEDIA_WORD = { image: 'photo', video: 'video', document: 'document', audio: 'voice note', voice: 'voice note' };
// Where to fetch a file the customer sent (the bot's own AI reads voice notes and photos).
const mediaFile = (m, type) => {
  const file = { url: m.kapso?.media_url || m.kapso?.media_data?.url, id: m[type]?.id, mime: m[type]?.mime_type || m.kapso?.media_data?.content_type };
  return Object.fromEntries(Object.entries(file).filter(([, v]) => typeof v === 'string' && v));
};
// A customer message as a chat turn. Voice notes are marked, so the team and the AI know how it came.
const turnOf = j => ({ role: 'user', content: j.extra?.understood === 'voice' ? '(voice note) ' + j.text : j.text || `[sent a ${j.extra?.media || 'message'}]` });

// What the shopper sent, as text the assistant understands, plus useful extras.
export function inboundContent(m) {
  const type = m?.type;
  // They corrected a message: the new wording. A deleted message says nothing.
  if (type === 'edit') return { text: m.edit?.message?.text?.body?.trim() };
  if (type === 'revoke') return {};
  if (type === 'text') return { text: m.text?.body?.trim() };
  if (type === 'interactive') {
    const r = m.interactive?.button_reply || m.interactive?.list_reply;
    return { text: r?.title?.trim(), buttonId: r?.id };
  }
  if (type === 'button') return { text: m.button?.text?.trim(), buttonId: m.button?.payload };
  if (type === 'audio' || type === 'voice') {
    // Our own AI listens to it. Kapso's transcript (when it has a confident one) is only a fallback.
    const t = m.kapso?.transcript;
    const said = typeof t === 'string' ? t : t?.text;
    const transcript = said?.trim() && !(Number(t?.confidence) < 0.4) ? said.trim() : '';
    return { media: 'voice note', file: mediaFile(m, type === 'voice' ? 'voice' : 'audio'), ...(transcript ? { transcript } : {}) };
  }
  if (['image', 'video', 'document'].includes(type)) {
    const caption = String(m[type]?.caption || m.kapso?.message_type_data?.caption || '').trim();
    return { ...(caption ? { text: caption } : {}), media: MEDIA_WORD[type], file: mediaFile(m, type) };
  }
  if (type === 'location') {
    const l = m.location || {};
    const place = [l.name, l.address].filter(Boolean).join(', ');
    return { text: place ? `My location: ${place}` : 'My location pin', location: { latitude: l.latitude, longitude: l.longitude, name: l.name, address: l.address } };
  }
  if (type === 'contacts') return { media: 'contact card' };
  if (['reaction', 'sticker', 'unsupported', 'system', 'ephemeral', 'order'].includes(type)) return {};
  const content = m.kapso?.content;
  return typeof content === 'string' && content.trim() ? { text: content.trim() } : {};
}

// Kapso's record of a chat (newest first) as conversation turns, oldest first: what the customer said,
// what the bot said, and what the team typed in the WhatsApp Business app (staff).
export function rebuildHistory(messages, { skip = new Set(), since = 0, limit = 20 } = {}) {
  const at = m => Number(m.timestamp) * 1000 || 0;
  const turns = [];
  for (const m of [...(messages || [])].reverse().sort((a, b) => at(a) - at(b))) {
    if (!m || skip.has(m.id) || (at(m) && at(m) < since) || ['reaction', 'system', 'ephemeral', 'unsupported', 'revoke', 'edit'].includes(m.type)) continue;
    const inbound = m.kapso?.direction ? m.kapso.direction === 'inbound' : !m.to;
    const c = inboundContent(m);
    const said = c.text || (c.transcript ? '(voice note) ' + c.transcript : '') || m.interactive?.body?.text?.trim() || (typeof m.kapso?.content === 'string' ? m.kapso.content.trim() : '');
    const content = said || (c.media ? (inbound ? `[sent a ${c.media}]` : `[${c.media}]`) : '');
    if (!content) continue;
    const staff = !inbound && ['business_app', 'history_sync'].includes(m.kapso?.origin);
    turns.push({ role: inbound ? 'user' : 'assistant', content: content.slice(0, 600), ...(staff ? { staff: true } : inbound ? {} : { bot: true }) });
  }
  return turns.slice(-limit);
}

const ALERT_HEAD = {
  human: '🔔 ADMIN NEEDED: a customer asked for a person',
  attention: '🔔 ADMIN NEEDED: the bot is asking you to attend to a customer',
  order: '🛒 ADMIN NEEDED: an order is ready for you to finish',
  unsupported: '🔔 ADMIN NEEDED: the bot is asking you to attend to a customer',
  reminder: '⏰ STILL WAITING: no admin has answered this customer yet',
  ask: '❓ THE BOT IS ASKING YOU',
  urgent: '🔴 URGENT: nobody has answered this customer',
  buying: '🛍 SOMEONE WANTS TO BUY and nobody is attending to them',
  failed: '⚠️ A WhatsApp reply was not delivered',
  ai: '⚠️ AI unavailable, the customer got a fallback answer',
  payment: '💰 PAYMENT TO CHECK: the customer says they have paid',
  done: '✅ DONE: the bot followed your instruction in the chat',
  undone: '⚠️ The bot could not do what you asked in the chat',
  order_auto: '🛒 NEW ORDER: payment details sent, waiting for the customer to pay',
};
const ATTENTION_KINDS = new Set(['human', 'attention', 'order', 'unsupported', 'payment']);
// How each kind shows in the admin panel's inbox.
const INBOX_TITLE = {
  human: 'Wants to talk to a person',
  attention: 'Needs your attention',
  unsupported: 'The bot could not handle this',
  order: 'New order: give the go-ahead',
  order_auto: 'New order: waiting for payment',
  payment: 'Says they have paid',
  off: 'Message while the bot is off',
};
const PANEL_HINT = { buying: 'Let the bot attend to them, or attend to them yourself.', urgent: 'Attend to them yourself, or let the bot attend.', ask: 'Reply to this message with your answer. The bot tells them in its own words and carries on.', order: 'Tap 👍 Approve to send the payment details (or Bot → Inbox in the admin panel).', order_auto: 'Once the money is in, tap ✅ Payment received to create the order.', payment: 'Check your MoMo or bank, then tap ✅ Payment received to create the order.' };

export function alertText(kind, phone, s = {}, detail = '') {
  const who = `${s.name ? s.name + ' · ' : ''}${handleOf({ phone, username: s.username })}`;
  const recent = (s.history || []).slice(-6).map(m => `${m.role === 'user' ? 'Customer' : 'Shop'}: ${String(m.content).slice(0, 300)}`);
  return [
    `${ALERT_HEAD[kind] || ALERT_HEAD.human}\nWhatsApp ${who}`,
    detail,
    recent.length ? 'Recent:\n' + recent.join('\n') : '',
    PANEL_HINT[kind] || '',
    s.questionId && (ATTENTION_KINDS.has(kind) || kind === 'ask') ? `Training question #${s.questionId}: your reply can be saved so the bot answers it next time.` : '',
    kind === 'ask' ? '' : 'Reply to this message to answer them on WhatsApp, or use the buttons.',
  ].filter(Boolean).join('\n\n');
}

export function openKapso(config, env = process.env, {
  answer = customerReply,
  send = (vars, to, message, phoneNumberId) => sendMessage(vars, phoneNumberId, to, message),
  markRead = (vars, phoneNumberId, messageId) => kapsoMarkRead(vars, phoneNumberId, messageId),
  notify = async () => {},
  now = Date.now,
  debounceMs = Number(env.KAPSO_DEBOUNCE_MS ?? 1000),
  brain,
  // ({ history, said }) => { kind: 'urgent' | 'buying' | 'none', note }: is an unattended chat worth an alert?
  classify = chatSignal,
  // How long the team gets to answer a customer the bot does not attend to before it checks (0 = checks at once).
  alertWaitMs = Math.max(0, Number(env.KAPSO_ALERT_WAIT_MINUTES ?? 2)) * 60000,
  summarize = summarizeChat,
  reminders = true,
  // How long the bot lets a team member who is chatting right now answer a new message first (0 = never waits).
  staffWaitMs = Number(env.KAPSO_STAFF_WAIT_MS ?? 20000),
  // When the bot has nothing helpful to say it waits for a person; after this long with no one, it carries on.
  teamWaitMs = Math.max(1, Number(env.KAPSO_TEAM_WAIT_MINUTES || 30)) * 60000,
  // (kind, file, { caption }) => what a voice note says or a photo shows (media.mjs). Null: no media AI set up.
  readMedia = createMediaReader({ env, config }),
  // The website, for what the team asks in a chat ("payment received, create the order").
  request = storeRequest,
  // Pause between tries when the website does not answer an order request.
  orderRetryMs = 2500,
  // (phoneNumberId, phone) => Kapso's latest messages with that customer, newest first. Rebuilds a chat the bot has no record of.
  fetchHistory,
  // (phoneNumberId) => Kapso's recent conversations, so people who wrote before the bot knew them are on the list too.
  fetchChats,
  // Milliseconds of "typing…" per character before a reply goes, so it arrives at a person's pace (0 = at once).
  typingMs = 0,
  // Buttons and menus under messages. Off: plain messages, the way a person writes.
  buttons = env.KAPSO_BUTTONS === 'true',
  // Settings to use when the database could not be opened, so an "off" bot is never on by accident.
  fallbackSettings = {},
} = {}) {
  const ids = phoneNumberIds(env);
  const secret = env.KAPSO_WEBHOOK_SECRET;
  if (!env.KAPSO_API_KEY || !ids.length || !ids.every(id => /^\d+$/.test(id)) || !(secret?.length >= 32) || !(config.botSecret?.length >= 32))
    throw Error('Check KAPSO_API_KEY, KAPSO_PHONE_NUMBER_ID (digits, comma separated for several), KAPSO_WEBHOOK_SECRET (32+ characters) and STORE_BOT_SECRET.');
  const memory = Math.max(1, Number(env.KAPSO_MEMORY_DAYS || 7)) * DAY;
  const handback = Math.max(1, Number(env.KAPSO_HANDOFF_HOURS || 12)) * HOUR;
  const allow = String(env.KAPSO_TEST_FROM || '').split(',').map(onlyDigits).filter(Boolean);
  if (allow.some(n => !digits.test(n))) throw Error('KAPSO_TEST_FROM must use country code and digits only.');
  const allowed = from => !allow.length || allow.includes(from);

  const file = env.KAPSO_STATE_FILE || './data/whatsapp.sqlite';
  if (env.RENDER && file !== ':memory:' && !resolve(file).startsWith('/var/data/')) throw Error('Set KAPSO_STATE_FILE=/var/data/whatsapp.sqlite on a persistent disk.');
  if (file !== ':memory:') mkdirSync(dirname(resolve(file)), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS inbox (id TEXT PRIMARY KEY, sender TEXT, stamp INTEGER, text TEXT, state TEXT);
    CREATE TABLE IF NOT EXISTS chats (sender TEXT PRIMARY KEY, updated INTEGER, data TEXT);
    CREATE TABLE IF NOT EXISTS outbox (id TEXT PRIMARY KEY, sender TEXT, stamp INTEGER);
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);`);
  for (const column of ['wamid TEXT', 'extra TEXT', 'arrived INTEGER']) {
    try { db.exec(`ALTER TABLE inbox ADD COLUMN ${column}`); } catch { /* already added */ }
  }

  const key = (pid, from) => pid + ':' + from;
  const parts = k => { const i = k.indexOf(':'); return [k.slice(0, i), k.slice(i + 1)]; };
  const load = k => {
    const row = db.prepare('SELECT data, updated FROM chats WHERE sender=? AND updated>?').get(k, now() - memory);
    const s = JSON.parse(row?.data || '{}');
    // After a quiet day, keep the memory (name, history) but drop half-finished questions.
    if (row && row.updated <= now() - DAY) for (const f of ['choices', 'choice', 'extra', 'askTown', 'tracking', 'review']) delete s[f];
    return s;
  };
  // Every chat is mirrored to the database (write-behind), so a restart, or a host without a disk, never loses it.
  const save = (k, s) => {
    const at = now();
    db.prepare('INSERT OR REPLACE INTO chats VALUES(?,?,?)').run(k, at, JSON.stringify(s));
    brain?.chatSave?.(k, s, at);
  };
  // A message the bot has not answered yet ('paused') keeps its words, so the bot can answer it once the team
  // hands the chat back. Everything else forgets them (the chat's history keeps what matters).
  const setState = (id, state) => db.prepare(state === 'paused' ? 'UPDATE inbox SET state=? WHERE id=?' : "UPDATE inbox SET state=?, text='' WHERE id=?").run(state, id);
  const setMeta = (k, v) => db.prepare('INSERT OR REPLACE INTO meta VALUES(?,?)').run(k, JSON.stringify(v));
  const getMeta = k => { const v = db.prepare('SELECT value FROM meta WHERE key=?').get(k)?.value; return v ? JSON.parse(v) : undefined; };
  const ours = id => !!db.prepare('SELECT 1 FROM outbox WHERE id=?').get(String(id));
  const remember = (id, k) => { if (id) db.prepare('INSERT OR IGNORE INTO outbox VALUES(?,?,?)').run(String(id), k, now()); };
  const find = phone => {
    if (!phone) return undefined;
    const row = db.prepare(`SELECT sender FROM chats WHERE sender IN (${ids.map(() => '?').join(',')}) AND updated>? ORDER BY updated DESC LIMIT 1`)
      .get(...ids.map(id => key(id, phone)), now() - memory)
      // The same person by their other identity: a WhatsApp ID, a number learned later, or @username.
      || db.prepare(`SELECT sender FROM chats WHERE updated>? AND (json_extract(data,'$.userId')=? OR json_extract(data,'$.number')=? OR '@'||lower(json_extract(data,'$.username'))=?) ORDER BY updated DESC LIMIT 1`)
        .get(now() - memory, phone, phone, String(phone).toLowerCase());
    return row && ids.includes(parts(row.sender)[0]) ? { k: row.sender, pid: parts(row.sender)[0] } : undefined;
  };
  // Who a WhatsApp event is about. WhatsApp leaves the number out for people with a username, so the ID counts too;
  // a chat keeps the identity it started with, whichever of the two arrives next.
  function identity(pid, phone, userId) {
    phone = String(phone ?? '').replace(/\D/g, '');
    if (!isCustomer(phone)) phone = '';
    userId = isUserId(userId) ? userId : '';
    const has = k => !!db.prepare('SELECT 1 FROM chats WHERE sender=?').get(k);
    if (phone && has(key(pid, phone))) return { id: phone, phone, userId };
    if (userId) {
      const row = has(key(pid, userId)) ? { sender: key(pid, userId) }
        : db.prepare("SELECT sender FROM chats WHERE sender LIKE ? AND json_extract(data,'$.userId')=? ORDER BY updated DESC LIMIT 1").get(pid + ':%', userId);
      if (row) return { id: parts(row.sender)[1], phone, userId };
    }
    return { id: phone || userId, phone, userId };
  }
  const know = (s, { phone, userId, username }) => { if (phone) s.number = phone; if (userId) s.userId = userId; if (username) s.username = cleanUsername(username); };
  // After a restart (on Render without a disk, the chat file starts empty), bring back the recent chats
  // and the learner's bookmarks from the database before answering anyone.
  const bootAt = now();
  const ready = (async () => {
    if (!brain?.chatsSince) return;
    try {
      let restored = 0;
      // Old, quiet chats go first; what is left is recent chats and the learner's bookmarks on them.
      await brain.chatsPrune?.(now() - memory).catch(error => console.warn('[whatsapp] could not tidy old chats:', describeError(error)));
      for (const { chat, data, updated } of await brain.chatsSince(0)) {
        if (chat.startsWith('learned:')) { if (!getMeta(chat)) setMeta(chat, data); continue; }
        if (!ids.includes(parts(chat)[0]) || updated <= now() - memory) continue;
        const local = db.prepare('SELECT data, updated FROM chats WHERE sender=?').get(chat);
        if (!local || (local.updated < bootAt && updated > local.updated)) {
          db.prepare('INSERT OR REPLACE INTO chats VALUES(?,?,?)').run(chat, updated, JSON.stringify(data));
          restored++;
        } else if (local.updated >= bootAt) {
          // A message came in while this was loading: the earlier chat first, then what just happened.
          const mine = JSON.parse(local.data);
          db.prepare('UPDATE chats SET data=? WHERE sender=?').run(JSON.stringify({ ...data, ...mine, history: [...(data.history || []), ...(mine.history || [])].slice(-30) }), chat);
          restored++;
        }
      }
      if (restored) console.log(`[whatsapp] restored ${restored} chat(s) from the database`);
    } catch (error) { console.warn('[whatsapp] could not restore chats from the database:', describeError(error)); }
  })();

  // The people list from WhatsApp itself: anyone who wrote in the last days and has no chat here yet (they wrote while
  // the bot was down, or hide their number) is added with what was said, so the team can find them and give access.
  let syncing;
  let syncedAt = 0;
  async function syncChats() {
    await ready;
    let added = 0;
    for (const pid of ids) {
      const recent = (await fetchChats(pid) || []).filter(c => Date.parse(c.last_active_at) > now() - memory);
      const missing = [];
      for (const c of recent) {
        const who = identity(pid, c.phone_number, c.business_scoped_user_id);
        if (!who.id || !allowed(who.id)) continue;
        const row = db.prepare('SELECT data FROM chats WHERE sender=?').get(key(pid, who.id));
        if (row) {
          const s = JSON.parse(row.data);
          know(s, { ...who, username: c.username });
          if (!s.name && c.contact_name) s.name = String(c.contact_name).slice(0, 60);
          if (JSON.stringify(s) !== row.data) db.prepare('UPDATE chats SET data=? WHERE sender=?').run(JSON.stringify(s), key(pid, who.id));
        } else if (Date.parse(c.last_active_at) < now() - 15000) missing.push({ c, who });
      }
      while (missing.length && !stopped) {
        await Promise.all(missing.splice(0, 4).map(async ({ c, who }) => {
          const k = key(pid, who.id);
          try {
            const history = rebuildHistory(await fetchHistory(pid, who.id, c.id), { since: now() - memory });
            // They wrote while this was loading: that message builds the chat itself.
            if (!history.length || db.prepare('SELECT 1 FROM chats WHERE sender=?').get(k) || db.prepare('SELECT 1 FROM inbox WHERE sender=?').get(k)) return;
            const s = { phoneNumberId: pid, history, conversationId: c.id, lastInboundAt: Date.parse(c.kapso?.last_inbound_at) || 0, reconciledAt: now() };
            if (c.contact_name) s.name = String(c.contact_name).slice(0, 60);
            know(s, { ...who, username: c.username });
            const at = Date.parse(c.last_active_at);
            db.prepare('INSERT OR IGNORE INTO chats VALUES(?,?,?)').run(k, at, JSON.stringify(s));
            brain?.chatSave?.(k, s, at);
            added++;
          } catch (error) { console.warn('[whatsapp] could not read the chat of', maskPhone(who.id), describeError(error)); }
        }));
      }
    }
    syncedAt = now();
    if (added) console.log(`[whatsapp] added ${added} chat(s) from WhatsApp that were not on the list`);
    return added;
  }
  /** Brings the list up to date with WhatsApp, at most once a minute. Never throws. */
  function sync() {
    if (!fetchChats || !fetchHistory || stopped) return Promise.resolve(0);
    if (!syncing && now() - syncedAt < 60000) return Promise.resolve(0);
    return (syncing ||= syncChats().catch(error => { console.warn('[whatsapp] could not list chats from WhatsApp:', describeError(error)); return 0; }).finally(() => { syncing = undefined; }));
  }

  const running = new Map();
  const settingsNow = () => (brain?.settings ? brain.settings() : fallbackSettings) || {};
  const backToBot = c => { c.paused = false; for (const f of TEAM_FIELDS) delete c[f]; };
  let stopped = false;
  let lastArrival = 0;

  // The admin panel's inbox. A database hiccup never blocks a customer's reply.
  async function record(kind, phone, s, { stage = '', data, detail } = {}) {
    if (!brain?.inboxOpen) return null;
    try {
      const note = s.attentionNote ? String(s.attentionNote).split('\n')[0] : '';
      return await brain.inboxOpen({ kind: kind === 'order_auto' ? 'order' : kind, phone, name: s.name, stage,
        title: kind === 'attention' && note ? note : INBOX_TITLE[kind] || INBOX_TITLE.human,
        detail: detail ?? [s.attentionNote, s.orderSummary].filter(Boolean).join('\n\n'), history: s.history,
        data: data ?? (kind === 'order' || kind === 'order_auto' ? s.orderData || {} : {}) });
    } catch (error) { console.warn('[brain] could not add to the admin inbox:', describeError(error)); return null; }
  }

  async function alert(kind, phone, s, detail) {
    try { await notify({ kind, phone, questionId: ATTENTION_KINDS.has(kind) || ['ask', 'reminder'].includes(kind) ? s.questionId : undefined, text: alertText(kind, phone, s, detail) }); }
    catch (error) { console.warn('[whatsapp] admin alert failed:', describeError(error)); }
  }

  async function sendOne(pid, to, message) {
    for (let attempt = 0; ; attempt++) {
      try { return await send(env, to, message, pid); }
      catch (error) {
        // Only errors that prove nothing was sent are retried; a timeout could duplicate.
        if (attempt < 2 && error instanceof KapsoError && error.retryable) { await sleep(1500 * (attempt + 1)); continue; }
        throw error;
      }
    }
  }

  async function deliver(pid, to, message) {
    const raw = typeof message === 'string' ? { text: message } : message;
    // Every customer message sounds like a person typed it: no dashes, no markdown, smart bold.
    const msg = { ...raw, text: chatText(raw.text) || raw.text };
    if (!buttons) { delete msg.buttons; delete msg.list; }
    const chunks = splitText(msg.text);
    for (let i = 0; i < chunks.length; i++) {
      const last = i === chunks.length - 1;
      const part = last && (msg.buttons?.length || msg.list?.rows?.length) ? { ...msg, text: chunks[i] } : chunks[i];
      let id;
      try { id = await sendOne(pid, to, part); }
      catch (error) {
        // Interactive messages can be refused by a client or number: fall back to plain text.
        if (typeof part === 'string' || !(error instanceof KapsoError) || error.code !== 'REQUEST') throw error;
        id = await sendOne(pid, to, plainText(part));
      }
      remember(id, key(pid, to));
    }
  }

  // Voice notes and photos: our own AI listens and looks (media.mjs). What it understood stays on the
  // message, so a restart never pays for it twice. Videos, documents and contact cards go to a person.
  async function readJobs(pid, live) {
    await Promise.all(live.map(async j => {
      const x = j.extra;
      if (!x.media || x.understood || x.unreadable) return;
      const kind = x.media === 'voice note' ? 'voice' : x.media === 'photo' ? 'photo' : '';
      let out = { ok: false, reason: 'unsupported' };
      if (kind && readMedia) {
        try { out = await readMedia(kind, { ...(x.file || {}), pid }, { caption: j.text || '' }); }
        catch (error) { out = { ok: false, reason: 'failed', error }; }
      }
      if (out.ok && out.kind === 'voice') { j.text = out.text; x.understood = 'voice'; }
      else if (out.ok && out.kind === 'photo') { j.text = photoText(out.photo, j.text); x.understood = 'photo'; x.seen = out.photo; }
      // Kapso's own transcript, when ours could not make it out.
      else if (kind === 'voice' && x.transcript) { j.text = x.transcript; x.understood = 'voice'; }
      else x.unreadable = out.reason || 'failed';
      db.prepare('UPDATE inbox SET text=?, extra=? WHERE id=?').run(String(j.text || '').slice(0, 4096), JSON.stringify(x), j.id);
    }));
  }

  // Nothing helpful to say (a voice note it could not make out, the AI down after every retry): the bot
  // stays quiet rather than ask the customer to send it again, tells the team, and answers again once
  // someone on the team has replied (or after KAPSO_TEAM_WAIT_MINUTES with no one).
  async function waitForTeam(k, from, s, turns, lastSeq, live, { note, error }) {
    if (error) console.warn('[whatsapp] waiting for the team in', maskPhone(from), describeError(error));
    s.history = withTurns(s.history, turns, lastSeq);
    s.waitTeam = { at: now(), note: String(note || 'The bot could not answer this').slice(0, 300) };
    const fresh = !s.paused;
    if (fresh) Object.assign(s, { paused: true, pausedAt: now(), pauseReason: 'attention', attentionNote: s.waitTeam.note });
    delete s.staffReplied;
    delete s.reminded;
    save(k, s);
    for (const j of live) setState(j.id, 'paused');
    await alert('attention', from, s, s.waitTeam.note + '\nThe bot is waiting for you: it answers this chat again once someone on the team replies.');
    if (fresh) await record('attention', from, s, { detail: s.waitTeam.note + '\n\nCustomer: ' + turns.map(t => t.content).join('\n').slice(0, 1500) });
    else if (brain?.inboxTouch) await brain.inboxTouch(from, s.history).catch(e => console.warn('[brain] inbox update failed:', describeError(e)));
  }

  // The bot is not attending to this person (switched off, or stopped for them): it sends nothing at all.
  // Their messages are kept for the team, and for the bot if it is told to attend to them later.
  // The team is not told about every message: only what is urgent, or someone buying, that nobody answers (checkUnattended).
  async function leaveToTeam(k, from, s, turns, lastSeq, live, why) {
    s.history = withTurns(s.history, turns, lastSeq);
    const at = Math.max(...live.map(j => j.arrived || 0)) || Date.now();
    const answered = s.watch && (s.takeoverAt || 0) > s.watch.at;
    const due = Date.now() + (Date.now() - (s.takeoverAt || 0) < ATTENDING_MS ? Math.max(alertWaitMs, ATTENDING_MS) : alertWaitMs);
    s.watch = { at, due: s.watch && !answered ? Math.min(s.watch.due, due) : due };
    save(k, s);
    for (const j of live) setState(j.id, 'paused');
    const said = turns.map(t => t.content).join('\n').slice(0, 1500);
    if (alertWaitMs === 0) await checkUnattended(k);
    if (why === 'off' && !s.paused) await record('off', from, s, { detail: said });
    else if (brain?.inboxTouch) await brain.inboxTouch(from, s.history).catch(error => console.warn('[brain] inbox update failed:', describeError(error)));
  }

  // A customer the bot does not attend to, some minutes after they wrote. Someone on the team answered: nothing to
  // report. Otherwise the chat is read (voice notes and photos too), and the team hears about it only when it is
  // urgent or the person is buying.
  async function checkUnattended(k) {
    const [pid, from] = parts(k);
    let s = load(k);
    const watch = s.watch;
    if (!watch || Date.now() < watch.due) return;
    const over = c => (c.takeoverAt || 0) > watch.at || !(quietFor(from, settingsNow(), c) || c.waitTeam) || Date.now() - watch.at > DAY / 2;
    const finish = told => {
      const c = load(k);
      // They wrote again meanwhile: that message has its own check.
      if (c.watch?.at === watch.at) delete c.watch;
      if (told) c.told = told;
      save(k, c);
      return c;
    };
    if (over(s)) { finish(); return; }
    const rows = unanswered(k).map(j => ({ ...j, extra: JSON.parse(j.extra || '{}') }));
    // The bot already asked for help here, so only something new and urgent is worth another alert.
    const told = s.told && Date.now() - s.told.at < TOLD_MS ? s.told.kind : s.waitTeam ? 'buying' : '';
    if (told === 'urgent') { finish(); return; }
    if (rows.some(j => j.extra.media)) {
      const before = new Map(rows.map(j => [j.id, turnOf(j).content]));
      await readJobs(pid, rows);
      s = load(k);
      for (const j of rows) {
        const turn = j.extra.understood && (s.history || []).findLast(m => m.role === 'user' && m.content === before.get(j.id));
        if (turn) turn.content = turnOf(j).content;
      }
      save(k, s);
    }
    // After a restart the words are only in the chat's history: everything since the shop last wrote.
    const tail = (s.history || []).slice((s.history || []).findLastIndex(m => m.role !== 'user') + 1);
    const said = (rows.length ? rows.map(turnOf) : tail).map(m => m.content).join('\n').slice(-1500);
    if (!said) { finish(); return; }
    let signal;
    if (rows.some(j => j.extra.seen?.kind === 'payment')) signal = { kind: 'urgent', note: 'Sent a payment screenshot' };
    else if (told) signal = plainSignal(said);
    else {
      const earlier = (s.history || []).slice(0, Math.max(0, (s.history || []).length - tail.length));
      try { signal = await classify({ history: earlier, said }); } catch { signal = plainSignal(said); }
    }
    // Reading took a moment: someone may have answered, or the bot was let in.
    if (over(load(k))) { finish(); return; }
    const report = ['urgent', 'buying'].includes(signal?.kind) && signal.kind !== told;
    const c = finish(report ? { kind: signal.kind, at: Date.now() } : undefined);
    if (report && !stopped) await alert(signal.kind, from, c, signal.note);
  }
  let checking;
  const checkAll = () => (checking ||= (async () => {
    await ready;
    for (const row of db.prepare("SELECT sender FROM chats WHERE updated > ? AND json_extract(data, '$.watch.due') <= ?").all(now() - DAY, Date.now())) {
      if (stopped) return;
      await checkUnattended(row.sender).catch(error => console.warn('[whatsapp] could not check a waiting chat:', describeError(error)));
    }
  })().finally(() => { checking = undefined; }));

  async function work(k) {
    const [pid, from] = parts(k);
    await ready;
    while (!stopped) {
      const jobs = db.prepare("SELECT rowid AS seq, * FROM inbox WHERE sender=? AND state='queued' ORDER BY rowid LIMIT 20").all(k);
      if (!jobs.length) return;
      // People often send a burst of short messages. Wait until they pause, then answer once.
      if (debounceMs > 0) {
        const newest = Math.max(...jobs.map(j => j.arrived || 0));
        const oldest = Math.min(...jobs.map(j => j.arrived || Date.now()));
        const wait = Math.min(debounceMs - (Date.now() - newest), debounceMs * 4 - (Date.now() - oldest));
        if (wait > 0) { await sleep(wait); continue; }
      }
      const live = [];
      for (const job of jobs) {
        if (job.stamp <= now() - DAY || !allowed(from)) setState(job.id, 'expired');
        else live.push({ ...job, extra: JSON.parse(job.extra || '{}') });
      }
      if (!live.length) continue;
      const s = load(k);
      s.phoneNumberId = pid;
      // No record of this chat (new to the bot, or lost): read it back from WhatsApp once, so we continue it instead of starting over.
      if (!s.history?.length && fetchHistory && !s.reconciledAt) {
        s.reconciledAt = now();
        try { s.history = rebuildHistory(await fetchHistory(pid, from, live.findLast(j => j.extra.conversationId)?.extra.conversationId || s.conversationId), { skip: new Set(live.map(j => j.wamid).filter(Boolean)), since: now() - memory }); }
        catch (error) { console.warn('[whatsapp] could not read earlier messages for', maskPhone(from), describeError(error)); }
        if (!s.history?.length) delete s.history;
      }
      const name = live.findLast(j => j.extra.name)?.extra.name;
      if (name) s.name = String(name).slice(0, 60);
      for (const j of live) if (j.extra.who) know(s, j.extra.who);
      s.lastInboundAt = Math.max(...live.map(j => j.stamp), s.lastInboundAt || 0);
      let turns = live.map(turnOf);
      const arrivedAt = Math.max(...live.map(j => j.arrived || 0));
      const lastSeq = Math.max(...live.map(j => Number(j.seq) || 0));
      // A team member wrote to this customer after these messages came in (on the phone or in the admin panel).
      const teamAnswered = () => !!db.prepare("SELECT 1 FROM inbox WHERE sender=? AND state='echo' AND rowid>?").get(k, lastSeq);
      let text = live.map(j => j.text).filter(Boolean).join('\n');
      const resume = live.some(j => RESUME.test(j.text || ''));
      // Picks up what the team changed in the admin panel (one tiny read, at most every 30 s).
      if (brain?.maybeReload) await brain.maybeReload().catch(error => console.warn('[brain] reload check failed:', describeError(error)));
      const settings = settingsNow();
      // "paused" means the team is attending to this chat (an inbox item, reminders); the bot keeps answering.
      // It ends after KAPSO_HANDOFF_HOURS. A stop ("hold") does not: it lasts until the team lifts it.
      if (s.paused && !s.hold && s.pausedAt && now() - s.pausedAt > handback) backToBot(s);
      // Switched off, or told not to attend to this person: nothing goes out, whatever they write.
      const why = quietFor(from, settings, s);
      if (why) { await leaveToTeam(k, from, s, turns, lastSeq, live, why); continue; }
      // Waiting for a person (the bot had nothing helpful to say): quiet until someone on the team replies.
      // If no one has within KAPSO_TEAM_WAIT_MINUTES, the bot carries on rather than leave the customer waiting.
      if (s.waitTeam && now() - s.waitTeam.at > teamWaitMs) delete s.waitTeam;
      if (s.waitTeam && !resume) { await leaveToTeam(k, from, s, turns, lastSeq, live, 'waiting'); continue; }
      // A team member is chatting with this customer right now: give them a moment to answer first, so the
      // customer never gets the same answer twice. If they answer, theirs stands; otherwise the bot replies.
      if (!resume && staffWaitMs > 0 && Date.now() - (s.takeoverAt || 0) < STAFF_ACTIVE_MS) {
        while (!stopped && Date.now() < arrivedAt + staffWaitMs && !teamAnswered()) await sleep(Math.min(500, arrivedAt + staffWaitMs - Date.now()));
      }
      const seenAt = Date.now();
      const lastWamid = live.findLast(j => j.wamid)?.wamid;
      if (lastWamid) Promise.resolve().then(() => markRead(env, pid, lastWamid)).catch(() => {});
      // Voice notes and photos become what they say or show, then go on like typed messages.
      if (!resume && live.some(j => j.extra.media)) {
        await readJobs(pid, live);
        turns = live.map(turnOf);
        text = live.map(j => j.text).filter(Boolean).join('\n');
      }
      let reply;
      let degraded;
      let unanswered = false;
      // { note, error }: nothing helpful to say, so the bot waits for a person.
      let quiet;
      const shots = live.filter(j => ['photo', 'document'].includes(j.extra.media));
      const paymentDetails = () => shots.map(j => j.extra.seen?.details).filter(Boolean).join('\n').slice(0, 600);
      const unread = live.filter(j => j.extra.media && !j.extra.understood);
      if (resume) {
        backToBot(s);
        reply = 'I’m back. How can I help?';
      } else if (s.awaitingPayment && shots.length && !shots.some(j => j.extra.seen?.kind === 'product')) {
        // A photo or file while we wait for their payment is almost always the payment screenshot.
        reply = PAYMENT_THANKS;
        s.paymentClaimedAt = now();
        const details = paymentDetails();
        (s.events ||= []).push({ kind: 'payment', detail: details ? 'Their screenshot shows: ' + details : `Sent a ${shots[0].extra.media} (payment screenshot?). Open WhatsApp to see it.` });
      } else if (shots.some(j => j.extra.seen?.kind === 'payment')) {
        // A payment screenshot with no order waiting for it: a person checks it.
        const details = paymentDetails();
        reply = teamHandoff(s, 'attention', 'Okay thanks, let me check the payment and confirm it here.', 'Payment screenshot to check' + (details ? ': ' + details : ''));
      } else if (unread.length) {
        quiet = { note: unread.map(j => `Sent a ${j.extra.media} the bot could not ${j.extra.media === 'voice note' ? 'make out' : 'open'}`).join('; ') + '. Open WhatsApp to see it.' };
      } else if (text) {
        // Long-term memory for this customer. A database hiccup never blocks the reply.
        let memory;
        if (brain) { try { memory = await brain.customer(from); } catch (error) { console.warn('[brain] memory unavailable:', describeError(error)); } }
        try {
          const extra = live.at(-1).extra;
          reply = await answer({ session: s, from, text, config, buttonId: extra.buttonId, location: live.findLast(j => j.extra.location)?.extra.location, voice: extra.voice, brain, memory, settings });
          if (memory) {
            if (s.name && !memory.name) memory.name = s.name;
            brain.learnFrom(memory, text, { town: s.selectedLocation?.town, items: s.draft?.items, name: s.name });
            memory.messages += live.length;
            memory.lastSeen = now();
            brain.touch(from);
          }
          if (reply && typeof reply === 'object' && reply.waitTeam) quiet = { note: reply.note, error: reply.error };
          else if (reply && typeof reply === 'object' && reply.degraded) degraded = reply.error || true;
          if (reply && typeof reply === 'object' && reply.unanswered) unanswered = true;
        } catch (error) {
          console.warn('[whatsapp] answer failed for', maskPhone(from), describeError(error));
          quiet = { note: 'The bot hit a problem answering this, so it is waiting for you.', error };
        }
      }
      // Typed at a person's pace ("typing…" shows meanwhile), counting the time the answer already took.
      const length = String(typeof reply === 'string' ? reply : reply?.text || '').length;
      if (typingMs > 0 && length && !quiet) {
        const until = seenAt + typingTime(length, typingMs);
        while (!stopped && Date.now() < until && !teamAnswered()) await sleep(Math.min(500, until - Date.now()));
      }
      if (stopped) return;
      // A team member already answered these messages (on the phone or in the admin panel): theirs stands.
      const current = load(k);
      if (!resume && teamAnswered()) {
        current.history = withTurns(current.history, turns, lastSeq);
        save(k, current);
        for (const j of live) setState(j.id, 'done');
        if (current.paused && brain?.inboxTouch) await brain.inboxTouch(from, current.history).catch(error => console.warn('[brain] inbox update failed:', describeError(error)));
        continue;
      }
      if (live.some(j => j.stamp <= now() - DAY)) { for (const j of live) setState(j.id, 'expired'); continue; }
      // Switched off or stopped while the answer was being written: it does not go out.
      const quietNow = quietFor(from, settingsNow(), current);
      if (quietNow) { await leaveToTeam(k, from, { ...current, name: s.name, phoneNumberId: pid, lastInboundAt: s.lastInboundAt }, turns, lastSeq, live, quietNow); continue; }
      if (quiet) { await waitForTeam(k, from, s, turns, lastSeq, live, quiet); continue; }
      const message = typeof reply === 'string' ? { text: reply } : reply?.text ? reply : { text: String(reply?.reply || '') };
      if (!message.text?.trim()) { save(k, { ...s, history: withTurns(s.history, turns, lastSeq) }); for (const j of live) setState(j.id, 'done'); continue; }
      const words = buttons ? plainText(message) : message.text;
      const said = chatText(words, { plain: true }) || words;
      // A holding reply is marked, so the next answer also covers what was left open.
      s.history = [...withTurns(s.history, turns, lastSeq), { role: 'assistant', content: said, bot: true, ...(unanswered && { unanswered: true }) }].slice(-30);
      // The bot handed something to the team (a person asked for, a complaint, an order to check): alert them.
      const handoff = s.handedOff;
      delete s.handedOff;
      // A question for the team, not a chat to take over: the bot waits for the answer and passes it on itself.
      const asks = handoff === 'attention' && s.askNow;
      delete s.askNow;
      // Someone on the team is chatting with them right now: they see it themselves. The reminder still comes if nobody answers.
      const seen = ['human', 'attention', 'unsupported'].includes(handoff) && !asks && Date.now() - (s.takeoverAt || 0) < STAFF_ACTIVE_MS && Number(brain?.settings().reminder ?? 10) > 0;
      if (handoff) { s.pausedAt = now(); delete s.staffReplied; delete s.reminded; }
      save(k, s);
      // Older turns fold into a short summary in long-term memory; recent turns stay word for word.
      if (brain && s.history.length > 24) compact(k, from);
      for (const j of live) setState(j.id, 'sending');
      try {
        await deliver(pid, from, message);
        for (const j of live) setState(j.id, 'done');
        if (s.needsReview) { const c = load(k); delete c.needsReview; save(k, c); }
      } catch (error) {
        for (const j of live) setState(j.id, 'failed');
        const c = load(k);
        c.needsReview = true;
        c.lastError = error.message;
        save(k, c);
        setMeta('lastSendError', { at: now(), to: maskPhone(from), error: describeError(error) });
        console.warn('[whatsapp] reply to', maskPhone(from), 'failed:', describeError(error));
        await alert('failed', from, c, error.message);
      }
      if (handoff) {
        if (!seen) await alert(asks ? 'ask' : handoff, from, s, asks ? s.asking?.question || s.attentionNote : [s.attentionNote, s.orderSummary].filter(Boolean).join('\n\n'));
        const item = await record(handoff, from, s, { stage: handoff === 'order' ? 'review' : '' });
        if (item && handoff === 'order') { const c = load(k); c.orderItem = item.id; save(k, c); }
        if (item && asks) { const c = load(k); if (c.asking) { c.asking.item = item.id; save(k, c); } }
      } else if (s.paused && brain?.inboxTouch) {
        // The team is attending: their inbox item shows the conversation as it goes on, bot replies included.
        await brain.inboxTouch(from, s.history).catch(error => console.warn('[brain] inbox update failed:', describeError(error)));
      }
      if (s.events?.length) await runEvents(k, from);
      if (degraded) {
        const last = getMeta('lastAiAlert') || 0;
        if (now() - last > 30 * 60000) { setMeta('lastAiAlert', now()); await alert('ai', from, s, typeof degraded === 'object' ? describeError(degraded) : ''); }
      }
    }
  }

  // Things the reply started that the team must know about: an order waiting for
  // payment (automatic mode) or a customer saying they have paid.
  async function runEvents(k, from) {
    const s = load(k);
    const events = s.events || [];
    delete s.events;
    save(k, s);
    for (const event of events) {
      if (event.kind === 'order') {
        const item = await record('order_auto', from, s, { stage: 'awaiting_payment' });
        if (item) { const c = load(k); c.awaitingPayment = item.id; c.orderItem = item.id; save(k, c); }
        await alert('order_auto', from, s, s.orderSummary || '');
      } else if (event.kind === 'payment') {
        const id = s.awaitingPayment;
        if (id && brain?.inboxUpdate) {
          try {
            const item = await brain.inboxGet(id);
            if (item) await brain.inboxUpdate(id, { status: 'open', stage: 'payment_claimed', history: s.history, unread: (item.unread || 0) + 1, data: { paymentClaimedAt: now(), paymentNote: event.detail || '' } });
          } catch (error) { console.warn('[brain] inbox update failed:', describeError(error)); }
        }
        await alert('payment', from, s, [event.detail, s.orderSummary].filter(Boolean).join('\n\n'));
      }
    }
  }

  // Summarize the oldest turns into the customer's memory (one small AI call per
  // dozen messages). If the AI is down, a plain summary of the facts is kept.
  const compacting = new Map();
  function compact(k, phone) {
    if (compacting.has(k)) return;
    const task = compactNow(k, phone).finally(() => compacting.delete(k));
    compacting.set(k, task);
  }
  async function compactNow(k, phone) {
    try {
      const s = load(k);
      const old = (s.history || []).slice(0, -12);
      if (old.length < 6) return;
      const memory = await brain.customer(phone);
      let summary;
      try { summary = await summarize(old, memory.summary); } catch { summary = ''; }
      if (!summary) summary = [memory.summary, 'Asked about: ' + old.filter(m => m.role === 'user').map(m => m.content).join(' | ').slice(0, 300)].filter(Boolean).join(' ');
      memory.summary = summary.slice(-900);
      brain.touch(phone);
      // Drop exactly the turns that were summarized, even if new ones arrived meanwhile.
      const fresh = load(k);
      let n = 0;
      while (n < old.length && fresh.history?.[n]?.content === old[n].content) n++;
      fresh.history = (fresh.history || []).slice(n);
      save(k, fresh);
    } catch (error) { console.warn('[brain] could not summarize chat:', describeError(error)); }
  }

  // A customer handed to the team and still unanswered after the reminder time: tell the admins again, once.
  async function remind() {
    const minutes = Number(brain?.settings().reminder ?? 10);
    if (!(minutes > 0) || stopped) return;
    const rows = db.prepare('SELECT sender, data FROM chats WHERE updated > ?').all(now() - DAY);
    for (const row of rows) {
      const s = JSON.parse(row.data);
      if (!s.paused || s.staffReplied || s.reminded || !ATTENTION_KINDS.has(s.pauseReason) || !(now() - (s.pausedAt || now()) > minutes * 60000)) continue;
      const [, phone] = parts(row.sender);
      const c = load(row.sender);
      c.reminded = true;
      save(row.sender, c);
      const waited = `Waiting about ${Math.round((now() - c.pausedAt) / 60000)} minutes.`;
      if (c.asking) await alert('ask', phone, c, `${c.asking.question}\n\n⏰ ${waited}`);
      else await alert('reminder', phone, c, waited + (c.attentionNote ? '\n' + c.attentionNote : ''));
    }
  }
  const reminderTimer = reminders ? setInterval(() => { void checkAll(); remind().catch(e => console.warn('[whatsapp] reminder failed', describeError(e))); }, 60000) : undefined;
  reminderTimer?.unref?.();

  function schedule(k) {
    if (running.has(k) || stopped) return;
    const task = Promise.resolve().then(() => work(k)).catch(e => console.error('[whatsapp] queue error', describeError(e)))
      .finally(() => running.delete(k));
    running.set(k, task);
  }

  function verify(raw, header) {
    const sig = String(header || '').trim().replace(/^sha256=/i, '');
    if (!/^[a-f0-9]{64}$/i.test(sig)) return false;
    return timingSafeEqual(Buffer.from(sig, 'hex'), createHmac('sha256', secret).update(raw).digest());
  }

  // The WhatsApp Business app sends its own automatic messages (greeting, away message) from the
  // shop's number, and they look exactly like a person replying on the phone. Two signs give them
  // away: they leave within seconds of the customer's message, and the same longer text goes to
  // every customer. Neither means the staff took the chat over.
  function repeatedAppText(to, m) {
    const text = String(m.text?.body || m.kapso?.content || '').trim();
    if (text.length < 40) return false;
    const id = 'apptext:' + createHash('sha1').update(text).digest('hex').slice(0, 20);
    const seen = getMeta(id);
    setMeta(id, { to: seen?.to || to, at: now() });
    return !!seen && seen.to !== to;
  }
  function automaticAppMessage(k, to, m) {
    const sent = Number(m.timestamp) * 1000;
    const lastIn = db.prepare("SELECT MAX(stamp) AS at FROM inbox WHERE sender=? AND state NOT IN ('echo','failure')").get(k)?.at;
    const quick = Number.isFinite(lastIn) && sent >= lastIn && sent - lastIn <= AUTO_REPLY_MS;
    const repeated = repeatedAppText(to, m);
    return quick || repeated;
  }

  function handleSent(pid, m, item) {
    if (m.kapso?.direction && m.kapso.direction !== 'outbound') return;
    if (ours(m.id)) return;
    const origin = String(m.kapso?.origin || '');
    const who = identity(pid, m.to || item.conversation?.phone_number, m.to_user_id || item.conversation?.business_scoped_user_id);
    const to = who.id;
    // A deleted or corrected message is not a new reply.
    if (['revoke', 'edit', 'reaction'].includes(m.type)) return;
    // Chats copied in when the number was connected: only learn the shop's standard texts from them.
    if (origin === 'history_sync') { if (isCustomer(to)) repeatedAppText(to, m); return; }
    // Only a clearly human origin pauses the bot; API sends (this bot, scripts) never do.
    const human = origin === 'business_app' || (/inbox|dashboard|manual|human|agent|app/i.test(origin) && !/cloud_api|^api$/i.test(origin));
    if (!human) return;
    if (!isCustomer(to) || !allowed(to)) return;
    const k = key(pid, to);
    // A quick reply the team reuses for every customer ("Payment received ✅ …") is still their instruction.
    if (origin === 'business_app' && !staffInstruction(m.text?.body || m.kapso?.content) && automaticAppMessage(k, to, m)) return;
    const echo = db.prepare('INSERT OR IGNORE INTO inbox (id,sender,stamp,text,state) VALUES (?,?,?,?,?)').run(k + ':' + m.id, k, Number(m.timestamp) * 1000, '', 'echo');
    if (!echo.changes) return;
    const s = load(k);
    know(s, { ...who, username: item.conversation?.username });
    if (!s.name && item.conversation?.contact_name) s.name = String(item.conversation.contact_name).slice(0, 60);
    const content = m.text?.body || m.kapso?.content;
    if (content) s.history = [...(s.history || []), { role: 'assistant', content: String(content), staff: true, seq: Number(echo.lastInsertRowid) }].slice(-30);
    // The bot reads what the team wrote and keeps answering alongside them; it never goes quiet for it.
    // If it was waiting for a person, this is the reply it waited for: it attends to the customer again.
    Object.assign(s, { takeoverAt: Date.now(), staffReplied: true });
    delete s.watch;
    delete s.told;
    delete s.waitTeam;
    delete s.asking;
    save(k, s);
    follow(k, pid, to, content);
  }

  function handleFailed(pid, m, item) {
    const to = identity(pid, m.to || m.recipient_id || item.conversation?.phone_number, m.to_user_id || m.recipient_user_id || item.conversation?.business_scoped_user_id).id;
    if (!isCustomer(to)) return;
    const k = key(pid, to);
    if (!db.prepare('INSERT OR IGNORE INTO inbox (id,sender,stamp,text,state) VALUES (?,?,?,?,?)').run(k + ':failed:' + m.id, k, now(), '', 'failure').changes) return;
    const e = m.errors?.[0] || m.kapso?.error || m.kapso?.errors?.[0] || m.error || {};
    const reason = [e.message || e.title || m.kapso?.status_reason || 'Unknown reason', e.code && `code ${e.code}`].filter(Boolean).join(', ');
    const s = load(k);
    Object.assign(s, { needsReview: true, lastError: reason });
    save(k, s);
    setMeta('lastSendError', { at: now(), to: maskPhone(to), error: reason });
    console.warn('[whatsapp] delivery failed to', maskPhone(to), reason);
    void alert('failed', to, s, /131047|24.?hour/i.test(reason) ? `${reason}\nThe customer has to message first (24-hour rule).` : reason);
  }

  function handleReceived(pid, m, item, stamp) {
    if (m.kapso?.direction === 'outbound') return;
    const who = identity(pid, m.from || item.conversation?.phone_number, m.from_user_id || item.conversation?.business_scoped_user_id);
    const from = who.id;
    if (!isCustomer(from)) { console.warn('[whatsapp] a message came without a number or WhatsApp ID, so it could not be read'); return; }
    if (!allowed(from)) return;
    const content = inboundContent(m);
    if (!content.text && !content.media) return;
    const extra = { ...content, name: item.conversation?.contact_name || m.kapso?.contact_name || m.profile?.name || undefined,
      who: { phone: who.phone, userId: who.userId, username: m.username || item.conversation?.username || undefined }, conversationId: item.conversation?.id || m.kapso?.whatsapp_conversation_id };
    delete extra.text;
    const k = key(pid, from);
    const inserted = db.prepare('INSERT OR IGNORE INTO inbox (id,sender,stamp,text,state,wamid,extra,arrived) VALUES (?,?,?,?,?,?,?,?)')
      .run(k + ':' + m.id, k, stamp, (content.text || '').slice(0, 4096), 'queued', String(m.id), JSON.stringify(extra), Date.now());
    if (inserted.changes) { lastArrival = now(); schedule(k); }
  }

  function accept(raw, headers) {
    if (!verify(raw, headers['x-webhook-signature'])) return 401;
    let payload;
    try { payload = JSON.parse(raw.toString('utf8')); } catch { return 400; }
    const event = headers['x-webhook-event'] || payload?.type || payload?.event;
    setMeta('lastWebhook', { at: now(), event });
    if (![RECEIVED, SENT, FAILED].includes(event)) return 200;
    const list = payload?.batch === true ? payload.data : [payload];
    if (!Array.isArray(list)) return 400;
    for (const item of list) {
      const m = item?.message;
      const pid = String(item?.phone_number_id ?? item?.conversation?.phone_number_id ?? '');
      if (!ids.includes(pid) || !m?.id || m.kapso?.passive) continue;
      if (event === FAILED) { handleFailed(pid, m, item); continue; }
      const stamp = Number(m.timestamp) * 1000;
      if (!Number.isSafeInteger(stamp) || stamp <= now() - DAY || stamp > now() + 300000) continue;
      if (event === SENT) handleSent(pid, m, item);
      else handleReceived(pid, m, item, stamp);
    }
    db.prepare('DELETE FROM inbox WHERE stamp <= ?').run(now() - 2 * DAY);
    db.prepare('DELETE FROM outbox WHERE stamp <= ?').run(now() - 2 * DAY);
    db.prepare('DELETE FROM chats WHERE updated <= ?').run(now() - memory);
    db.prepare("DELETE FROM meta WHERE key LIKE 'learned:%' AND substr(key, 9) NOT IN (SELECT sender FROM chats)").run();
    db.prepare("DELETE FROM meta WHERE key LIKE 'apptext:%' AND json_extract(value, '$.at') <= ?").run(now() - 30 * DAY);
    return 200;
  }

  async function webhook(req, res) {
    try {
      const chunks = [];
      let length = 0;
      for await (const chunk of req) {
        if ((length += chunk.length) > 1048576) { res.writeHead(413).end(); return; }
        chunks.push(chunk);
      }
      const code = accept(Buffer.concat(chunks), req.headers);
      // The setup probe sends one unsigned request on purpose; only warn for real deliveries.
      if (code === 401 && req.headers['x-webhook-event'] !== 'kapso.probe') console.warn('[whatsapp] webhook signature rejected. KAPSO_WEBHOOK_SECRET must match the secret on the Kapso webhook.');
      res.writeHead(code, { 'content-type': 'text/plain' }).end(code === 200 ? 'ok' : '');
    } catch (error) {
      console.error('[whatsapp] webhook error', describeError(error));
      if (!res.headersSent) res.writeHead(503).end();
    }
  }

  // An instruction the team wrote in the chat: "payment received, create the order" finishes the WhatsApp
  // order waiting in this chat (the same as Payment received in the admin panel) and sends the customer
  // their order number; "send them the payment details" gives the go-ahead. Runs in the background.
  const following = new Set();
  function follow(k, pid, phone, text) {
    let ask = staffInstruction(text);
    if (!ask || following.has(k)) return;
    const s = load(k);
    if (ask.kind === 'confirm') ask = s.awaitingPayment ? { kind: 'paid' } : s.orderPending ? { kind: 'approve' } : null;
    if (!ask) return;
    if (!s.orderData) {
      // No order the bot put together in this chat: say so, so no one waits for an order that never comes.
      // (Quiet when the order was just finished, by the bot or in the admin panel.)
      if (ask.kind === 'paid' && !quietFor(phone, settingsNow(), s) && !(s.lastOrder && now() - s.lastOrder.at < 2 * DAY)) {
        void alert('undone', phone, s, 'You said the payment came in, but this chat has no order the bot put together, so there is nothing for it to create. Create it in the admin panel (Orders → New order) and send the customer their order number.');
      }
      return;
    }
    // "Send the payment details" only means something while the order waits for the go-ahead.
    if (ask.kind === 'approve' && !s.orderPending) return;
    following.add(k);
    const task = orderStep(k, pid, phone, ask)
      .then(done => alert(done.ok ? 'done' : 'undone', phone, load(k), done.text))
      .catch(error => console.warn('[whatsapp] could not follow the team in', maskPhone(phone), describeError(error)))
      .finally(() => { following.delete(k); running.delete('follow:' + k); });
    running.set('follow:' + k, task);
  }
  // The order's inbox item (the website creates the order from it). Made now if saving it failed earlier.
  async function orderItemFor(k, phone) {
    const s = load(k);
    if (s.awaitingPayment || s.orderItem) return s.awaitingPayment || s.orderItem;
    const item = await record('order', phone, s, { stage: s.orderPending ? 'review' : 'awaiting_payment' });
    if (!item) return null;
    const c = load(k);
    c.orderItem = item.id;
    save(k, c);
    return item.id;
  }
  async function orderStep(k, pid, phone, ask) {
    const orderId = await orderItemFor(k, phone);
    if (!orderId) return { ok: false, text: 'The order could not be saved to the admin inbox (database problem), so it was not created. Try again in a minute, or create it in the admin panel.' };
    return ask.kind === 'paid' ? finishPaid(k, pid, phone, orderId, ask) : approve(k, pid, phone, orderId);
  }
  // Both return { ok, text }: what happened, for the team.
  async function finishPaid(k, pid, phone, orderId, ask) {
    let done;
    for (let attempt = 1; !done; attempt++) {
      try {
        done = await request(config, '/api/integrations/orders', { action: 'whatsapp-paid', inboxId: orderId, phone, ...(ask.paymentMethod ? { paymentMethod: ask.paymentMethod } : {}), ...(ask.momoNetwork ? { momoNetwork: ask.momoNetwork } : {}) });
      } catch (error) {
        // A slow or waking website is tried again (it makes the same order only once, so that is safe);
        // a clear refusal (wrong details, 4xx) is not.
        const refused = ['STORE_AUTH', 'STORE_ROUTE'].includes(error.code) || (error.status >= 400 && error.status < 500);
        if (attempt < 3 && !refused && !stopped) { await sleep(orderRetryMs * attempt); continue; }
        return { ok: false, text: `The payment came in, but the order could not be created: ${error.message}\nTry again, or finish it in the admin panel: Bot → Inbox → Payment received.` };
      }
    }
    const c = load(k);
    // The order is done: the chat goes back to normal, with the bot attending.
    delete c.awaitingPayment;
    delete c.paymentClaimedAt;
    delete c.orderItem;
    if (c.draft) delete c.draft.items;
    for (const f of ['orderData', 'orderSummary', 'review', 'ordering', 'fulfilment']) delete c[f];
    backToBot(c);
    c.lastOrder = { ref: done.orderRef || '', at: now() };
    if (done.already) { save(k, c); return { ok: true, text: `Order ${done.orderRef} was already created for this chat, so nothing new was made.`, orderRef: done.orderRef }; }
    if (done.message) c.history = [...(c.history || []), { role: 'assistant', content: done.message, bot: true }].slice(-30);
    save(k, c);
    const by = done.paymentMethod === 'MOMO' ? `${done.momoNetwork || ''} MoMo`.trim() : done.paymentMethod === 'BANK' ? 'bank transfer' : done.paymentMethod === 'CASH' ? 'cash' : 'payment';
    if (done.message && !stopped) {
      try { await deliver(pid, phone, done.message); }
      catch (error) { return { ok: false, text: `Order ${done.orderRef} was created, but its WhatsApp message did not send: ${error.message}`, orderRef: done.orderRef }; }
    }
    return { ok: true, orderRef: done.orderRef, text: done.orderRef
      ? `Order ${done.orderRef} created as paid (${by}). The customer got their order number${done.smsSent ? ' and an SMS' : ''}. If it was paid another way, change it in Orders.`
      : 'The order was created as paid, but it has no order number yet. Check it in Orders and message the customer.' };
  }
  async function approve(k, pid, phone, orderId) {
    const s = load(k);
    const text = paymentMessage(brain?.business?.() || {}, { total: s.orderData?.total, confirmed: true });
    if (!text) return { ok: false, text: 'The payment details could not be sent: none are saved. Add them in the admin panel: Bot → Teach → Payment details.' };
    if (!stopped) {
      try { await deliver(pid, phone, text); }
      catch (error) { return { ok: false, text: 'The payment details did not send: ' + error.message }; }
    }
    const c = load(k);
    c.awaitingPayment = orderId;
    delete c.orderPending;
    c.history = [...(c.history || []), { role: 'assistant', content: text, bot: true }].slice(-30);
    save(k, c);
    if (brain?.inboxUpdate) await brain.inboxUpdate(orderId, { stage: 'awaiting_payment', note: 'Approved in the WhatsApp chat. Payment details sent.' }).catch(error => console.warn('[brain] inbox update failed:', describeError(error)));
    return { ok: true, text: 'Payment details sent. Once the money is in, say "payment received" in the chat (or press Payment received) and the bot creates the order.' };
  }

  // Staff replies from the admin panel (or Telegram). The bot reads them and keeps answering alongside the team.
  // asBot: the bot's own words, passing on the team's answer to something it asked. The chat stays with the bot.
  async function sendTo(phone, text, { asBot = false } = {}) {
    const found = find(customerId(phone));
    if (found) phone = parts(found.k)[1];
    if (!found) throw new Error('No recent WhatsApp chat with that number. They need to message the shop first.');
    const s = load(found.k);
    if (s.lastInboundAt && now() - s.lastInboundAt > DAY) {
      throw new KapsoError('Their last message was over 24 hours ago, so WhatsApp blocks free replies until they message again.', { kind: 'WINDOW_CLOSED' });
    }
    await deliver(found.pid, phone, String(text));
    const c = load(found.k);
    if (asBot) {
      const item = c.asking?.item;
      // Covers what they asked before it; something new they are asking right now still gets its own answer.
      db.prepare('INSERT INTO inbox (id,sender,stamp,text,state) VALUES (?,?,?,?,?)').run(found.k + ':answer:' + randomUUID(), found.k, c.lastInboundAt || now(), '', 'done');
      c.history = [...(c.history || []), { role: 'assistant', content: String(text), bot: true }].slice(-30);
      const { hold, orderPending, pausedAt } = c;
      backToBot(c);
      // An order still waiting for the go-ahead, or a stop, is not settled by an answer.
      if (hold || orderPending) Object.assign(c, { paused: true, pauseReason: orderPending ? 'order' : 'staff', pausedAt, ...(hold ? { hold } : {}), ...(orderPending ? { orderPending } : {}) });
      delete c.needsReview;
      save(found.k, c);
      if (item && brain?.inboxUpdate) await brain.inboxUpdate(item, { status: 'done', unread: 0, history: c.history, note: 'Answered in Telegram. The bot told the customer.' }).catch(error => console.warn('[brain] inbox update failed:', describeError(error)));
      return found.pid;
    }
    // Noted like a reply typed on the phone, so the bot knows the team answered and never repeats it.
    const echo = db.prepare('INSERT INTO inbox (id,sender,stamp,text,state) VALUES (?,?,?,?,?)').run(found.k + ':staff:' + randomUUID(), found.k, now(), '', 'echo');
    c.history = [...(c.history || []), { role: 'assistant', content: String(text), staff: true, seq: Number(echo.lastInsertRowid) }].slice(-30);
    Object.assign(c, { takeoverAt: Date.now(), staffReplied: true });
    delete c.watch;
    delete c.told;
    delete c.needsReview;
    delete c.waitTeam;
    delete c.asking;
    save(found.k, c);
    follow(found.k, found.pid, phone, text);
    return found.pid;
  }

  // ── What the team's buttons in Telegram do ─────────────────────────────────
  // Customer messages the bot has not answered: held back while it waited for the team, and not answered
  // by anyone since (a team reply or a bot reply after them covers them).
  const unanswered = k => db.prepare(`SELECT rowid AS seq, * FROM inbox WHERE sender=? AND state='paused' AND stamp>?
    AND rowid > COALESCE((SELECT MAX(rowid) FROM inbox WHERE sender=? AND state IN ('echo','done','sending','failed')), 0) ORDER BY rowid`).all(k, now() - DAY, k);

  /** One chat at a glance: who, what it is waiting for, any order, and whether WhatsApp still lets us write. */
  function chatInfo(k, s = load(k), updated) {
    const [pid, phone] = parts(k);
    const waiting = unanswered(k).length;
    const order = s.awaitingPayment ? (s.paymentClaimedAt ? 'claimed' : 'payment') : s.orderPending ? 'approve' : s.orderData ? 'review' : s.draft?.items?.length ? 'basket' : '';
    const settings = settingsNow();
    const why = quietFor(phone, settings, s);
    const { mode, only } = attendance(settings);
    const state = why === 'stopped' ? 'hold' : why === 'off' ? 'off' : s.asking ? 'asking' : s.waitTeam || waiting ? 'waiting' : s.needsReview ? 'failed'
      : s.paused && ATTENTION_KINDS.has(s.pauseReason) && !s.staffReplied ? 'attention' : 'bot';
    const windowLeft = s.lastInboundAt ? Math.max(0, DAY - (now() - s.lastInboundAt)) : 0;
    return { phone, pid, name: s.name || '', username: s.username || '', number: isUserId(phone) ? s.number || '' : phone, state, tagged: mode === 'only' && only.includes(phone), asking: s.asking?.question || '', waiting, order, windowLeft, updated, lastInboundAt: s.lastInboundAt || 0,
      note: s.waitTeam?.note || s.attentionNote || (s.needsReview ? s.lastError || '' : ''), orderSummary: s.orderSummary || '',
      total: s.orderData?.total, items: s.draft?.items || [], history: s.history || [] };
  }
  /** Recent chats, newest first, each at a glance. */
  function chats(limit = 60) {
    return db.prepare('SELECT sender, data, updated FROM chats WHERE updated>? ORDER BY updated DESC LIMIT ?').all(now() - memory, limit)
      .filter(r => ids.includes(parts(r.sender)[0])).map(r => chatInfo(r.sender, JSON.parse(r.data), r.updated));
  }
  const info = phone => { const f = find(customerId(phone)); return f ? chatInfo(f.k) : null; };

  /**
   * "Bot, take over": the bot handles this chat again from now, and answers right away whatever the customer
   * sent that no one has answered (voice notes and photos it could not read are tried again).
   */
  function takeOver(phone) {
    const found = find(customerId(phone));
    if (!found) return null;
    const { k } = found;
    const s = load(k);
    if (quietFor(parts(k)[1], settingsNow())) return { ...chatInfo(k, s), botOff: true, answering: 0 };
    backToBot(s);
    // Answer now: no waiting for a team member who may be typing.
    delete s.takeoverAt;
    const rows = unanswered(k);
    // Those messages are in the chat's history already (noted while the bot waited): they come out, so they
    // are answered as new and never show twice. Older rows lost their words; the history still has them.
    const history = s.history || [];
    let tail = 0;
    while (tail < history.length && history[history.length - 1 - tail].role === 'user') tail++;
    const tailTurns = history.slice(history.length - tail);
    const paired = Math.min(tail, rows.length);
    let answering = 0;
    rows.forEach((row, i) => {
      const extra = JSON.parse(row.extra || '{}');
      delete extra.unreadable;
      const turn = tailTurns[tailTurns.length - rows.length + i];
      const text = row.text || (!extra.media && turn ? String(turn.content).replace(/^\(voice note\) /, '') : '');
      if (!text && !extra.media) { setState(row.id, 'done'); return; }
      db.prepare("UPDATE inbox SET state='queued', text=?, extra=?, arrived=0 WHERE id=?").run(text.slice(0, 4096), JSON.stringify(extra), row.id);
      answering++;
    });
    const windowOpen = s.lastInboundAt && now() - s.lastInboundAt < DAY;
    const lastWord = !rows.length && tail && windowOpen;
    if (lastWord) {
      // Nothing held back, yet the customer has the last word: answer that.
      db.prepare('INSERT INTO inbox (id,sender,stamp,text,state,extra,arrived) VALUES (?,?,?,?,?,?,?)')
        .run(k + ':resume:' + randomUUID(), k, s.lastInboundAt, tailTurns.map(t => t.content).join('\n').slice(0, 4096), 'queued', JSON.stringify({ name: s.name }), 0);
      answering = 1;
    }
    s.history = history.slice(0, history.length - (rows.length ? paired : lastWord ? tail : 0));
    save(k, s);
    if (answering) schedule(k);
    return { ...chatInfo(k), answering };
  }

  /**
   * The order in a chat, from the team's buttons: 'approve' sends the payment details for it, 'paid' creates it
   * as paid ({ paymentMethod, momoNetwork }), 'decline' cancels it ({ text } goes to the customer first),
   * 'details' sends the payment details. Returns { ok, text }.
   */
  async function orderAction(phone, action, { paymentMethod, momoNetwork, text } = {}) {
    const found = find(customerId(phone));
    if (!found) return { ok: false, text: 'No recent WhatsApp chat with that number.' };
    const { k, pid } = found;
    phone = parts(k)[1];
    const s = load(k);
    const orderId = s.awaitingPayment || s.orderItem;
    const windowOpen = s.lastInboundAt && now() - s.lastInboundAt <= DAY;
    const closed = { ok: false, text: 'Their last message was over 24 hours ago, so WhatsApp only lets us write once they message again.' };
    if (following.has(k)) return { ok: false, text: 'Still working on the last request for this chat. Give it a few seconds.' };
    following.add(k);
    try {
      if (action === 'paid') {
        if (!s.orderData) return { ok: false, text: 'There is no WhatsApp order the bot put together in this chat. Create it in the admin panel (Orders → New order).' };
        return await orderStep(k, pid, phone, { kind: 'paid', paymentMethod, momoNetwork });
      }
      if (action === 'approve' || (action === 'details' && s.orderPending)) {
        if (!s.orderData) return { ok: false, text: 'There is no WhatsApp order waiting for your go-ahead in this chat.' };
        if (!windowOpen) return closed;
        return await orderStep(k, pid, phone, { kind: 'approve' });
      }
      if (action === 'details') {
        if (!windowOpen) return closed;
        const message = paymentMessage(brain?.business?.() || {}, { total: s.orderData?.total });
        if (!message) return { ok: false, text: 'No payment details are saved. Add them in the admin panel: Bot → Teach → Payment details.' };
        await deliver(pid, phone, message);
        const c = load(k);
        c.history = [...(c.history || []), { role: 'assistant', content: message, bot: true }].slice(-30);
        save(k, c);
        return { ok: true, text: 'Payment details sent.' };
      }
      if (action === 'decline') {
        if (!orderId && !s.orderData) return { ok: false, text: 'There is no order in this chat to cancel.' };
        if (text) await sendTo(phone, text);
        const c = load(k);
        delete c.awaitingPayment; delete c.paymentClaimedAt; delete c.orderItem;
        if (c.draft) delete c.draft.items;
        for (const f of ['orderData', 'orderSummary', 'review', 'ordering', 'fulfilment']) delete c[f];
        backToBot(c);
        save(k, c);
        if (orderId && brain?.inboxUpdate) await brain.inboxUpdate(orderId, { status: 'done', stage: 'declined', unread: 0, note: 'Cancelled in Telegram.' }).catch(error => console.warn('[brain] inbox update failed:', describeError(error)));
        return { ok: true, text: 'Order cancelled' + (text ? ' and your message sent' : '') + '. The bot is handling the chat again.' };
      }
      return { ok: false, text: 'Unknown order action.' };
    } catch (error) {
      return { ok: false, text: error.message || describeError(error) };
    } finally { following.delete(k); }
  }

  /** Waits (up to ms) until the bot has finished answering this chat. */
  async function settle(phone, ms = 60000) {
    const f = find(customerId(phone));
    const task = f && running.get(f.k);
    if (!task) return;
    let timer;
    await Promise.race([task, new Promise(r => { timer = setTimeout(r, ms); timer.unref?.(); })]);
    clearTimeout(timer);
  }

  // ── Learning from finished chats, a few at a time ─────────────────────────
  // Each chat keeps a bookmark (the last turn studied), so a chat is never read
  // twice and the learner picks up exactly where it stopped, even after a restart.
  const turnId = m => createHash('sha1').update(m.role + '\u0000' + m.content).digest('hex').slice(0, 16);
  // Older chats have no staff marks: replies after a hand-off, until the bot is back, were the team's.
  const HANDED_OFF = /connected you to an admin|with our team (?:now|for a quick check)|an admin will|team will (?:confirm|attend)/i;
  function labelTurns(history) {
    let team = false;
    return history.map(m => {
      if (m.role === 'user') return { who: 'CUSTOMER', content: m.content };
      if (m.staff) return { who: 'SHOP', content: m.content };
      if (m.bot) return { who: 'BOT', content: m.content };
      const who = team && !/^I’m back/.test(m.content) ? 'SHOP' : 'BOT';
      if (HANDED_OFF.test(m.content)) team = true;
      if (/^I’m back/.test(m.content)) team = false;
      return { who, content: m.content };
    });
  }
  /** Settled chats with turns not yet studied, those with the team's own answers first. */
  function studyQueue(limit = 2, { quietMs = 10 * 60000 } = {}) {
    const rows = db.prepare('SELECT sender, data, updated FROM chats WHERE updated > ? AND updated < ? ORDER BY updated ASC LIMIT 200').all(now() - memory, now() - quietMs);
    const out = [];
    for (const row of rows) {
      if (!ids.includes(parts(row.sender)[0])) continue;
      const history = JSON.parse(row.data).history || [];
      const mark = getMeta('learned:' + row.sender);
      let from = 0;
      if (mark?.last) { const at = history.findLastIndex(m => turnId(m) === mark.last); if (at >= 0) from = at + 1; }
      const fresh = history.slice(from);
      if (fresh.length < 2) continue;
      const turns = labelTurns(history).slice(from);
      const shop = turns.filter(t => t.who === 'SHOP').length;
      out.push({ chat: row.sender, phone: parts(row.sender)[1], turns, shop, last: turnId(history.at(-1)) });
    }
    return out.sort((a, b) => b.shop - a.shop).slice(0, limit);
  }
  // Bookmarks live in the database too: after a restart the learner never studies (and pays for) a chat twice.
  const markStudied = (chat, last) => { const mark = { last, at: now() }; setMeta('learned:' + chat, mark); brain?.chatSave?.('learned:' + chat, mark, mark.at); };
  const activity = () => ({ busy: running.size > 0, lastArrival, queued: db.prepare("SELECT COUNT(*) n FROM inbox WHERE state='queued'").get().n });

  // Session changes the admin panel may make: the order now waiting for payment, or a finished basket.
  function update(phone, patch = {}) {
    const found = find(customerId(phone));
    if (!found) return false;
    const s = load(found.k);
    if ('awaitingPayment' in patch) {
      const id = Number(patch.awaitingPayment);
      if (Number.isSafeInteger(id) && id > 0) s.awaitingPayment = id;
      else { delete s.awaitingPayment; delete s.paymentClaimedAt; }
    }
    if (patch.clearBasket === true) {
      if (s.orderData) s.lastOrder = { at: now() };
      if (s.draft) delete s.draft.items;
      for (const f of ['orderData', 'orderSummary', 'review', 'ordering', 'fulfilment']) delete s[f];
    }
    save(found.k, s);
    return true;
  }

  function setPaused(phone, paused) {
    phone = customerId(phone);
    const found = find(phone);
    if (!found) return false;
    const s = load(found.k);
    // A stop keeps the bot quiet in this chat until the team lifts it (attend.mjs keeps it in the settings too).
    if (paused) Object.assign(s, { paused: true, hold: true, pausedAt: now(), pauseReason: 'staff', staffReplied: true });
    else { backToBot(s); delete s.review; }
    save(found.k, s);
    return true;
  }

  for (const row of db.prepare("SELECT DISTINCT sender FROM inbox WHERE state='queued'").all()) {
    if (ids.includes(parts(row.sender)[0])) schedule(row.sender);
  }

  return {
    webhook, accept, ids,
    chat: phone => { const f = find(customerId(phone)); return f ? load(f.k) : {}; },
    list: () => db.prepare(`SELECT sender, data FROM chats WHERE updated>? ORDER BY updated DESC LIMIT 30`).all(now() - memory)
      .filter(r => ids.includes(parts(r.sender)[0])).map(r => ({ phone: parts(r.sender)[1], phoneNumberId: parts(r.sender)[0], session: JSON.parse(r.data) })),
    sendTo,
    remind, checkUnattended: checkAll,
    resume: phone => setPaused(phone, false),
    pause: phone => setPaused(phone, true),
    update, studyQueue, markStudied, activity,
    chats, sync, info, takeOver, orderAction, settle,
    status: () => ({
      numbers: ids, testSenders: allow.map(maskPhone),
      lastWebhook: getMeta('lastWebhook'), lastSendError: getMeta('lastSendError'),
      queued: db.prepare("SELECT COUNT(*) n FROM inbox WHERE state='queued'").get().n,
      chats: db.prepare('SELECT COUNT(*) n FROM chats WHERE updated>?').get(now() - memory).n,
    }),
    idle: async () => { while (running.size || compacting.size) await Promise.all([...running.values(), ...compacting.values()]); },
    close: async () => { stopped = true; clearInterval(reminderTimer); await checking; await Promise.all(running.values()); await Promise.all(compacting.values()); db.close(); },
  };
}
