import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openKapso } from '../kapso.mjs';
import { createTelegramHandler, startTelegram, telegramSecret, TELEGRAM_PATH } from '../telegram.mjs';
import { alertKeyboard, phoneFrom, phoneInCard, prettyPhone } from '../telegram-panel.mjs';

test('numbers are read the way people type them', () => {
  for (const typed of ['0240000000', '024 000 0000', '+233 24 000 0000', '233240000000', '240000000', '00233240000000', '(024) 000-0000']) {
    assert.equal(phoneFrom(typed), '233240000000', typed);
  }
  assert.equal(phoneFrom('+44 7700 900123'), '447700900123');
  for (const text of ['RD-1394', '1394', 'hello 0240000000', 'call me', '']) assert.equal(phoneFrom(text), '', text);
  assert.equal(prettyPhone('233240000000'), '+233 24 000 0000');
  assert.equal(phoneInCard('🔔 ADMIN NEEDED\nWhatsApp Ama · +233240000000\n\nRecent:'), '233240000000');
  assert.equal(phoneInCard('Done.\n\n👤 Ama · +233 24 000 0000\n\n🤖 The bot is handling this chat.'), '233240000000');
  assert.equal(phoneInCard('Order for Ama. Call us on WhatsApp +233240000000'), '');
});

test('alerts carry the buttons for what they are about', () => {
  const data = kind => alertKeyboard(kind, '233240000000').flat().map(b => b.callback_data);
  assert.deepEqual(data('payment'), ['p:c:233240000000', 'p:t:233240000000', 'p:pd:233240000000', 'p:rp:233240000000', 'p:i:233240000000']);
  assert.ok(data('order').includes('p:ok:233240000000'));
  assert.deepEqual(data('done'), ['p:c:233240000000']);
  assert.equal(alertKeyboard('human'), undefined);
  for (const kind of ['human', 'attention', 'order', 'payment', 'order_auto', 'reminder', 'message']) {
    assert.ok(alertKeyboard(kind, '233240000000').flat().every(b => Buffer.byteLength(b.callback_data) <= 64));
  }
});

// ── "Bot, take over" on a real chat ──────────────────────────────────────────
const env = { KAPSO_PHONE_NUMBER_ID: '123456789', KAPSO_STATE_FILE: ':memory:', KAPSO_API_KEY: 'test', KAPSO_WEBHOOK_SECRET: 's'.repeat(32) };
const config = { botSecret: 'k'.repeat(32), storeUrl: 'https://example.org' };
const from = '233240000000';
const now = Date.now();
function post(bot, body, type = 'received') {
  const raw = Buffer.from(JSON.stringify(body));
  return bot.accept(raw, { 'x-webhook-event': 'whatsapp.message.' + type, 'x-webhook-signature': createHmac('sha256', env.KAPSO_WEBHOOK_SECRET).update(raw).digest('hex') });
}
const customer = (id, body, seconds = 0) => ({ phone_number_id: env.KAPSO_PHONE_NUMBER_ID, message: { id, from, timestamp: Math.floor(now / 1000) + seconds, type: 'text', text: { body }, kapso: { direction: 'inbound' } } });
function kapso(answer, extra = {}) {
  const sent = [], alerts = [], asked = [];
  const bot = openKapso(config, env, { now: () => now, debounceMs: 0, staffWaitMs: 0, markRead: async () => {}, reminders: false, readMedia: null,
    answer: async args => { asked.push({ text: args.text, history: structuredClone(args.session.history || []) }); return answer(args); },
    notify: async a => alerts.push(a), send: async (_, to, msg) => { sent.push(typeof msg === 'string' ? msg : msg.text); return 'out-' + sent.length; }, ...extra });
  return { bot, sent, alerts, asked };
}
const userTurns = (bot, text) => bot.chat(from).history.filter(m => m.role === 'user' && m.content === text).length;

test('a chat the bot stopped in: "Bot, take over" answers what was waiting, once, from the same history', async () => {
  let down = true;
  const t = kapso(({ text }) => { if (down) throw new Error('AI down'); return 'Yes, we have it in L. Want to order one?'; });
  post(t.bot, customer('c1', 'Do you have the black hoodie in L?'));
  await t.bot.idle();
  assert.equal(t.sent.length, 0);
  assert.equal(t.alerts.at(-1).kind, 'attention');
  let info = t.bot.info(from);
  assert.equal(info.state, 'waiting');
  assert.equal(info.waiting, 1);
  assert.equal(userTurns(t.bot, 'Do you have the black hoodie in L?'), 1);
  // The admin taps 🤖 Bot, take over.
  down = false;
  const r = t.bot.takeOver(from);
  assert.equal(r.answering, 1);
  await t.bot.idle();
  assert.equal(t.sent.at(-1), 'Yes, we have it in L. Want to order one?');
  assert.equal(t.asked.at(-1).text, 'Do you have the black hoodie in L?');
  // The question is in the history once, followed by the answer; the chat is the bot's again.
  assert.equal(userTurns(t.bot, 'Do you have the black hoodie in L?'), 1);
  assert.equal(t.bot.chat(from).history.at(-1).content, 'Yes, we have it in L. Want to order one?');
  info = t.bot.info(from);
  assert.equal(info.state, 'bot');
  assert.equal(info.waiting, 0);
  // Nothing left: taking over again answers nothing twice.
  assert.equal(t.bot.takeOver(from).answering, 0);
  await t.bot.idle();
  assert.equal(t.sent.length, 1);
  await t.bot.close();
});

test('a paused chat: the messages that came in meanwhile are answered together when the bot takes over', async () => {
  const t = kapso(({ text }) => 'Reply to ' + text.replace(/\n/g, ' + '));
  post(t.bot, customer('c1', 'Hi'));
  await t.bot.idle();
  t.bot.pause(from);
  post(t.bot, customer('c2', 'How much is the tee?', 10));
  post(t.bot, customer('c3', 'And delivery to Kumasi?', 20));
  await t.bot.idle();
  assert.equal(t.sent.length, 1);
  assert.equal(t.bot.info(from).state, 'hold');
  assert.equal(t.bot.info(from).waiting, 2);
  assert.equal(t.bot.takeOver(from).answering, 2);
  await t.bot.idle();
  assert.equal(t.sent.at(-1), 'Reply to How much is the tee? + And delivery to Kumasi?');
  assert.equal(userTurns(t.bot, 'How much is the tee?'), 1);
  assert.equal(userTurns(t.bot, 'And delivery to Kumasi?'), 1);
  assert.equal(t.bot.chat(from).hold, undefined);
  await t.bot.close();
});

test('the bot switched off for everyone: take over says so instead of pretending', async () => {
  const brain = { settings: () => ({ whatsapp: 'off' }), customer: async () => ({}), chatSave: () => {}, chatsSince: async () => [], chatsPrune: async () => {}, inboxOpen: async () => null, inboxTouch: async () => {} };
  const t = kapso(() => 'hello', { brain });
  post(t.bot, customer('c1', 'Hi'));
  await t.bot.idle();
  assert.equal(t.bot.takeOver(from).botOff, true);
  assert.equal(t.bot.takeOver('233200000000'), null);
  await t.bot.close();
});

test('order buttons: decline with a message clears the order and hands the chat back to the bot', async () => {
  const updates = [];
  const brain = { settings: () => ({}), business: () => ({ momoNetwork: 'MTN', momoNumber: '0551234567' }), customer: async () => { throw new Error('none'); }, chatSave: () => {}, chatsSince: async () => [], chatsPrune: async () => {},
    inboxOpen: async item => ({ id: 77, ...item }), inboxTouch: async () => {}, inboxUpdate: async (id, patch) => { updates.push({ id, ...patch }); return { id }; }, inboxGet: async id => ({ id }) };
  const t = kapso(({ session, text }) => {
    if (text !== 'yes place it') return 'ok';
    Object.assign(session, { orderData: { total: 150 }, orderSummary: 'Tee ×1\nTotal: GHS 150', paused: true, pauseReason: 'order', handedOff: 'order', orderPending: true });
    return 'Our team will check your order.';
  }, { brain });
  post(t.bot, customer('c1', 'yes place it'));
  await t.bot.idle();
  assert.equal(t.bot.info(from).order, 'approve');
  const details = await t.bot.orderAction(from, 'details');
  assert.equal(details.ok, true, details.text);
  assert.match(t.sent.at(-1), /Your order is confirmed ✅[^]*GHS 150[^]*0551234567/);
  assert.equal(t.bot.info(from).order, 'payment');
  const r = await t.bot.orderAction(from, 'decline', { text: 'Sorry, that tee just sold out. Can I show you the white one?' });
  assert.equal(r.ok, true, r.text);
  assert.equal(t.sent.at(-1), 'Sorry, that tee just sold out. Can I show you the white one?');
  assert.deepEqual(updates.at(-1), { id: 77, status: 'done', stage: 'declined', unread: 0, note: 'Cancelled in Telegram.' });
  const info = t.bot.info(from);
  assert.equal(info.order, '');
  assert.equal(info.state, 'bot');
  assert.equal((await t.bot.orderAction(from, 'paid')).ok, false);
  await t.bot.close();
});

// ── The Telegram panel ───────────────────────────────────────────────────────
function fakeWhatsapp() {
  const calls = [];
  const card = { phone: from, pid: '1', name: 'Ama', state: 'waiting', waiting: 1, order: 'claimed', windowLeft: 20 * 3600000, updated: Date.now(), lastInboundAt: Date.now() - 600000,
    note: 'Sent a voice note the bot could not make out', orderSummary: 'Ama · Tee Black L ×1\nTotal: GHS 150', total: 150, items: [],
    history: [{ role: 'user', content: 'I have paid' }, { role: 'assistant', content: 'Thank you! We’ll confirm it shortly.', bot: true }] };
  const quiet = { ...card, phone: '233200000000', name: 'Kofi', state: 'bot', waiting: 0, order: '', note: '' };
  return {
    calls,
    info: p => [card, quiet].find(c => c.phone === p) || null,
    chats: () => [card, quiet],
    takeOver: p => { calls.push(['takeOver', p]); return { ...card, answering: 1 }; },
    settle: async () => {},
    pause: p => { calls.push(['pause', p]); return true; },
    resume: () => true,
    sendTo: async (p, text) => { calls.push(['sendTo', p, text]); },
    orderAction: async (p, action, options) => { calls.push(['orderAction', p, action, options]); return { ok: true, text: 'Order RD-5 created as paid (Telecel MoMo).' }; },
    chat: () => ({ history: card.history }), list: () => [],
  };
}
function telegram({ writer } = {}) {
  const state = { users: {} }, sent = [];
  let id = 100;
  const whatsapp = fakeWhatsapp();
  const api = async (method, body) => { const result = { message_id: method === 'editMessageText' ? body.message_id : ++id }; sent.push({ method, body }); return result; };
  const handle = createTelegramHandler({ state, save: async () => {}, api, config: {}, adminIds: ['7'], whatsapp, writer, assistant: async () => ({ reply: 'assistant answer' }) });
  let n = 0;
  const say = (text, reply) => handle({ message: { message_id: ++n, text, from: { id: 7 }, chat: { id: 7, type: 'private' }, ...(reply ? { reply_to_message: reply } : {}) } });
  const tap = (data, messageId = 555) => handle({ callback_query: { id: 'q', data, from: { id: 7 }, message: { message_id: messageId, chat: { id: 7, type: 'private' } } } });
  const last = () => sent.filter(s => ['sendMessage', 'editMessageText'].includes(s.method)).at(-1).body;
  const buttons = () => (last().reply_markup?.inline_keyboard || []).flat().map(b => b.callback_data).filter(Boolean);
  return { state, sent, whatsapp, say, tap, last, buttons };
}

test('send a number: that customer’s card, with one tap to let the bot take over', async () => {
  const t = telegram();
  await t.say('024 000 0000');
  assert.match(t.last().text, /👤 Ama · \+233 24 000 0000/);
  assert.match(t.last().text, /⏳ The bot stopped and is waiting for you: Sent a voice note/);
  assert.match(t.last().text, /💰 They say they have paid/);
  for (const data of ['p:t:' + from, 'p:pd:' + from, 'p:rp:' + from, 'p:i:' + from, 'p:fu:' + from, 'p:dc:' + from]) assert.ok(t.buttons().includes(data), data);
  // Replying to the card answers that customer.
  await t.say('Thank you, confirmed', { message_id: t.sent.at(-1).body.message_id ?? 101, text: t.last().text });
  assert.deepEqual(t.whatsapp.calls.at(-1), ['sendTo', from, 'Thank you, confirmed']);
  const before = t.sent.length;
  await t.tap('p:t:' + from);
  assert.deepEqual(t.whatsapp.calls.at(-1), ['takeOver', from]);
  assert.match(t.sent.slice(before).find(m => m.body.text).body.text, /On it: the bot is answering Ama \(\+233 24 000 0000\) now/);
  // Once the bot has had its go, the card is updated with what happened (here it still could not answer).
  await new Promise(r => setTimeout(r, 10));
  assert.match(t.last().text, /still could not answer/);
  await t.say('0200000000');
  assert.match(t.last().text, /🤖 The bot is handling this chat/);
  await t.say('0277777777');
  assert.match(t.last().text, /No WhatsApp chat with \+233 27 777 7777/);
});

test('reply, have the bot write it, payment received and pause: all by buttons', async () => {
  const written = [];
  const t = telegram({ writer: async args => { written.push(args); return 'Hi Ama! Good news: the black hoodie is back in L. Want me to keep one for you?'; } });
  await t.tap('p:rp:' + from);
  assert.match(t.last().text, /Type your message for Ama/);
  await t.say('Your parcel left today 🚚');
  assert.deepEqual(t.whatsapp.calls.at(-1), ['sendTo', from, 'Your parcel left today 🚚']);
  assert.match(t.last().text, /✅ Sent on WhatsApp/);
  // The next text is an ordinary message again, not another reply.
  await t.say('What sizes do we have?');
  assert.equal(t.whatsapp.calls.filter(c => c[0] === 'sendTo').length, 1);
  await t.tap('p:i:' + from);
  await t.say('tell her the black hoodie is back in L');
  assert.equal(written[0].instruction, 'tell her the black hoodie is back in L');
  assert.equal(written[0].name, 'Ama');
  assert.match(t.last().text, /Message for Ama[^]*the black hoodie is back in L[^]*Send it\?/);
  const send = t.buttons().find(d => d.startsWith('p:s:'));
  await t.tap(send);
  assert.deepEqual(t.whatsapp.calls.at(-1), ['sendTo', from, 'Hi Ama! Good news: the black hoodie is back in L. Want me to keep one for you?']);
  await t.tap(send);
  assert.match(t.last().text, /expired/);
  await t.tap('p:pd:' + from);
  assert.match(t.last().text, /Payment received from Ama[^]*GHS 150/);
  assert.ok(t.buttons().includes(`p:pm:${from}:Telecel`));
  await t.tap(`p:pm:${from}:Telecel`);
  assert.deepEqual(t.whatsapp.calls.at(-1), ['orderAction', from, 'paid', { paymentMethod: 'MOMO', momoNetwork: 'Telecel' }]);
  assert.match(t.last().text, /✅ Order RD-5 created as paid/);
  await t.tap(`p:pm:${from}:BANK`);
  assert.deepEqual(t.whatsapp.calls.at(-1)[3], { paymentMethod: 'BANK' });
  await t.tap('p:h:' + from);
  assert.deepEqual(t.whatsapp.calls.at(-1), ['pause', from]);
});

test('the menu keyboard, the chat lists and replies to alerts after a restart', async () => {
  const t = telegram();
  await t.say('💬 Chats');
  assert.match(t.last().text, /Chats that need you[^]*Ama/);
  assert.ok(!/Kofi/.test(t.last().text));
  assert.ok(t.buttons().includes('p:c:' + from));
  await t.tap('p:l:all');
  assert.match(t.last().text, /Kofi/);
  await t.say('🛒 Orders & drafts');
  assert.match(t.last().text, /Orders & drafts[^]*Ama[^]*GHS 150/);
  await t.say('☰ Menu');
  assert.match(t.last().text, /REDOX control panel[^]*1 chat needs you/);
  await t.say('🔎 Find a number');
  await t.say('not a number');
  assert.match(t.last().text, /doesn’t look like a WhatsApp number/);
  await t.say('+233 24 000 0000');
  assert.match(t.last().text, /👤 Ama/);
  // The alert's link was lost in a restart: its text still says who it is about.
  await t.say('We have it in L', { message_id: 9999, text: '🔔 ADMIN NEEDED\nWhatsApp Ama · +233240000000\n\nRecent:' });
  assert.deepEqual(t.whatsapp.calls.at(-1), ['sendTo', from, 'We have it in L']);
});

test('webhook mode: only Telegram can post, each update is handled once, and the state comes back from the database', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tg-'));
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    if (!String(url).startsWith('https://api.telegram.org/')) return original(url, options);
    const method = String(url).split('/').at(-1);
    calls.push({ method, body: JSON.parse(options.body) });
    return Response.json({ ok: true, result: method === 'sendMessage' ? { message_id: calls.length } : true });
  };
  const saved = [];
  const brain = { chatGet: async key => (key === 'telegram:state' ? { users: { 7: {} }, waAlerts: { 42: from } } : undefined), chatSave: (key, value) => saved.push([key, structuredClone(value)]),
    settings: () => ({}), questions: async () => [] };
  const env = { TELEGRAM_MODE: 'webhook', TELEGRAM_WEBHOOK_URL: 'https://bot.example' + TELEGRAM_PATH, TELEGRAM_BOT_TOKEN: 'fake', TELEGRAM_ADMIN_IDS: '7', STORE_BOT_SECRET: 'x'.repeat(40), BOT_STATE_FILE: join(dir, 'state.json') };
  try {
    const stop = await startTelegram({}, env, undefined, brain);
    const hook = calls.find(c => c.method === 'setWebhook').body;
    assert.equal(hook.url, 'https://bot.example/telegram/webhook');
    assert.equal(hook.secret_token, telegramSecret(env.STORE_BOT_SECRET));
    assert.ok(!calls.some(c => c.method === 'getUpdates'));
    const deliver = async (body, secret = hook.secret_token) => {
      const res = { code: 0, writeHead(code) { this.code = code; return this; }, end() { return this; } };
      const req = { method: 'POST', headers: { 'x-telegram-bot-api-secret-token': secret }, async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body)); } };
      await stop.webhook(req, res);
      await new Promise(r => setTimeout(r, 30));
      return res.code;
    };
    const update = { update_id: 5, message: { message_id: 1, text: '/menu', from: { id: 7 }, chat: { id: 7, type: 'private' } } };
    assert.equal(await deliver(update, 'wrong'), 401);
    assert.equal(calls.filter(c => c.method === 'sendMessage').length, 0);
    assert.equal(await deliver(update), 200);
    assert.equal(await deliver(update), 200);
    const menus = calls.filter(c => c.method === 'sendMessage' && /REDOX control panel/.test(c.body.text));
    assert.equal(menus.length, 1);
    // Saved to the database too, so a restart without a disk keeps it.
    assert.equal(saved.at(-1)[0], 'telegram:state');
    assert.equal(saved.at(-1)[1].waAlerts[42], from);
    // Alerts come with their buttons.
    await stop.notify({ kind: 'payment', phone: from, text: '💰 PAYMENT TO CHECK\nWhatsApp Ama · +233240000000' });
    const alert = calls.filter(c => c.method === 'sendMessage').at(-1).body;
    assert.ok(alert.reply_markup.inline_keyboard.flat().some(b => b.callback_data === 'p:pd:' + from));
    stop();
  } finally {
    globalThis.fetch = original;
    await rm(dir, { recursive: true, force: true });
  }
});
