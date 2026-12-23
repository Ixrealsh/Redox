import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { openBrain, cleanBusiness, paymentLines, officialNumbers } from '../brain.mjs';
import { verifyAdminRequest, runAdminAction, signAdminRequest, publicBaseUrl } from '../admin-api.mjs';
import { customerReply, PAYMENT_THANKS } from '../whatsapp.mjs';
import { openKapso } from '../kapso.mjs';

const from = '233240000000';
const config = { botSecret: 'k'.repeat(32), storeUrl: 'https://example.org' };
const business = { momoNetwork: 'MTN', momoNumber: '0551234567', momoName: 'Redox DesignX', bankName: 'GCB', bankAccountNumber: '1234567890', bankAccountName: 'Redox DesignX Ltd', paymentNote: 'Use your name as the reference.' };
const brainFor = () => openBrain({ BRAIN_STATE_FILE: ':memory:' }, { flushMs: -1 });
const setRow = (brain, key, value) => brain._db.query('INSERT INTO bot_settings (key, value, updated) VALUES ($1,$2,$3) ON CONFLICT (key) DO UPDATE SET value=excluded.value', [key, value, Date.now()]);

async function brainWithDb() {
  // The same database the admin panel writes to, shared with the brain under test.
  const { connect } = await import('../brain.mjs');
  const db = await connect({ BRAIN_STATE_FILE: ':memory:' });
  const brain = await openBrain({}, { db, flushMs: -1 });
  brain._db = db;
  return brain;
}

test('shop facts are cleaned; payment lines and official numbers come only from them', () => {
  const clean = cleanBusiness(JSON.stringify({ ...business, evil: 'x', momoName: '  Redox DesignX  ', hours: '' }));
  assert.equal(clean.evil, undefined);
  assert.equal(clean.momoName, 'Redox DesignX');
  assert.equal(clean.hours, undefined);
  assert.deepEqual(paymentLines(clean), ['MTN Mobile Money: 0551234567 (Redox DesignX)', 'Bank transfer: GCB, account 1234567890 (Redox DesignX Ltd)']);
  assert.deepEqual(paymentLines({ momoNumber: '055' }), [], 'a short number is not a payment number');
  assert.deepEqual(officialNumbers(clean), ['0551234567', '1234567890']);
});

test('the inbox keeps one item per customer and kind, but every order on its own', async () => {
  const brain = await brainFor();
  const a = await brain.inboxOpen({ kind: 'human', phone: from, name: 'Ama', title: 'Wants a person', history: [{ role: 'user', content: 'human' }] });
  const b = await brain.inboxOpen({ kind: 'human', phone: from, name: 'Ama', title: 'Wants a person', history: [{ role: 'user', content: 'hello?' }] });
  assert.equal(a.id, b.id);
  assert.equal(b.unread, 2);
  const o1 = await brain.inboxOpen({ kind: 'order', phone: from, title: 'New order', data: { total: 110 }, stage: 'review' });
  const o2 = await brain.inboxOpen({ kind: 'order', phone: from, title: 'New order', data: { total: 75 }, stage: 'review' });
  assert.notEqual(o1.id, o2.id);
  await brain.inboxTouch(from, [{ role: 'user', content: 'any update?' }]);
  assert.equal((await brain.inboxGet(o1.id)).history.at(-1).content, 'any update?');
  const done = await brain.inboxUpdate(o1.id, { status: 'done', stage: 'completed', data: { orderRef: 'RD-9' } });
  assert.equal(done.status, 'done');
  assert.deepEqual(done.data, { total: 110, orderRef: 'RD-9' });
  assert.equal((await brain.inbox('open')).length, 2);
  assert.equal((await brain.stats()).openInbox, 2);
  await assert.rejects(brain.setSetting('orders', 'sometimes'), /approve or/);
  assert.equal(await brain.setSetting('orders', 'AUTO'), 'auto');
  await brain.close();
});

test('changes saved by the admin panel are picked up after the panel bumps rev', async () => {
  const brain = await brainWithDb();
  assert.deepEqual(brain.business(), {});
  await setRow(brain, 'business', JSON.stringify(business));
  await brain._db.query("INSERT INTO bot_knowledge (topic, content, pinned, source, created, updated) VALUES ('Hours', 'We open 9am to 7pm', 1, 'admin', 1, 1)");
  assert.equal(await brain.maybeReload(0), false, 'nothing changed until rev moves');
  await setRow(brain, 'rev', '2');
  assert.equal(await brain.maybeReload(0), true);
  assert.equal(brain.business().momoNumber, '0551234567');
  assert.ok(brain.relevant('when do you open').some(line => /9am/.test(line)));
  assert.equal(await brain.maybeReload(0), false);
  await brain.close();
});

test('admin requests must be signed, fresh and never replayed', () => {
  const secret = 'z'.repeat(40);
  const raw = Buffer.from(JSON.stringify({ action: 'status' }));
  const time = 1_700_000_000_000;
  const headers = { 'x-redox-time': String(time), 'x-redox-signature': signAdminRequest(secret, time, raw.toString()) };
  const seen = new Map();
  assert.equal(verifyAdminRequest(raw, headers, secret, { now: time + 1000, seen }), '');
  assert.equal(verifyAdminRequest(raw, headers, secret, { now: time + 2000, seen }), 'replayed');
  assert.equal(verifyAdminRequest(raw, headers, secret, { now: time + 10 * 60000 }), 'expired');
  assert.equal(verifyAdminRequest(Buffer.from('{"action":"send"}'), headers, secret, { now: time }), 'bad signature');
  assert.equal(verifyAdminRequest(raw, { ...headers, 'x-redox-signature': createHmac('sha256', 'other'.repeat(8)).update(`${time}.${raw}`).digest('hex') }, secret, { now: time }), 'bad signature');
  assert.equal(verifyAdminRequest(raw, headers, 'short', { now: time }), 'not configured');
  assert.equal(publicBaseUrl({}, 'https://bot.example.com/webhooks/kapso'), 'https://bot.example.com');
  assert.equal(publicBaseUrl({ BOT_PUBLIC_URL: 'https://x.dev/' }, ''), 'https://x.dev');
});

test('admin actions send as the shop, hand chats back and set what the bot waits for', async () => {
  const calls = [];
  const whatsapp = {
    status: () => ({ numbers: ['1'], lastWebhook: null, lastSendError: null, queued: 0, chats: 3 }),
    chat: () => ({ questionId: 7 }),
    sendTo: async (phone, text, options) => { calls.push(['send', phone, text, options]); if (phone === '233200000000') throw new Error('Their last message was over 24 hours ago'); },
    resume: phone => { calls.push(['resume', phone]); return true; },
    pause: phone => { calls.push(['pause', phone]); return true; },
    update: (phone, patch) => { calls.push(['update', phone, patch]); return true; },
  };
  const ok = await runAdminAction({ action: 'send', phone: '+233 24 000 0000', text: 'Pay to MTN 0551234567', resume: true, session: { awaitingPayment: 4 } }, { whatsapp });
  assert.equal(ok.status, 200);
  assert.deepEqual(calls, [['send', from, 'Pay to MTN 0551234567', { pause: false }], ['resume', from], ['update', from, { awaitingPayment: 4 }]]);
  calls.length = 0;
  await runAdminAction({ action: 'send', phone: from, text: 'The answer', resumeIfQuestion: 7 }, { whatsapp });
  assert.deepEqual(calls.map(c => c[0]), ['send', 'resume'], 'a customer waiting on that question gets the bot back');
  const closed = await runAdminAction({ action: 'send', phone: '233200000000', text: 'hi' }, { whatsapp });
  assert.equal(closed.status, 409);
  assert.match(closed.body.error, /24 hours/);
  assert.equal((await runAdminAction({ action: 'send', phone: 'abc', text: 'hi' }, { whatsapp })).status, 400);
  assert.equal((await runAdminAction({ action: 'send', phone: from, text: '' }, { whatsapp })).status, 400);
  assert.equal((await runAdminAction({ action: 'send', phone: from, text: 'x' }, {})).status, 503);
  const status = await runAdminAction({ action: 'status' }, { whatsapp });
  assert.equal(status.body.whatsapp.chats, 3);
});

test('payment questions get the exact details from the admin panel, never the AI', async () => {
  const brain = { business: () => business };
  const session = {};
  const reply = await customerReply({ session, text: 'how do I pay?', from, config, brain, assistant: async () => assert.fail('no AI') });
  assert.match(reply, /MTN Mobile Money: 0551234567 \(Redox DesignX\)/);
  assert.match(reply, /Bank transfer: GCB, account 1234567890/);
  assert.match(reply, /Use your name as the reference/);
  // No details saved yet: the AI answers (and may say the team will send them).
  const none = await customerReply({ session: {}, text: 'what is your momo number', from, config, brain: { business: () => ({}) }, assistant: async () => ({ reply: 'Our team will send the payment details shortly.' }) });
  assert.match(none, /team will send/);
});

test('a reply with a number the team never gave is stopped', async () => {
  const brain = { business: () => business };
  const invented = await customerReply({ session: {}, text: 'do you take momo', from, config, brain, assistant: async () => ({ reply: 'Yes, send it to 0209999999 please.' }) });
  assert.match(invented, /0551234567/, 'the real details replace the invented number');
  const session = {};
  const stranger = await customerReply({ session, text: 'who made this shirt?', from, config, brain, assistant: async () => ({ reply: 'Call our tailor on 0207777777.' }) });
  assert.equal(session.paused, true);
  assert.equal(session.pauseReason, 'attention');
  assert.equal(typeof stranger, 'string');
  const fine = await customerReply({ session: {}, text: 'my other number is 0241112222, is size L ok?', from, config, brain, assistant: async () => ({ reply: 'Sure, we will call 0241112222 shortly.' }) });
  assert.match(fine, /0241112222/, "the customer's own number is fine");
});

test('automatic mode sends payment details on confirm; "I have paid" is passed to the team', async () => {
  const brain = { business: () => business, inboxOpen: async () => ({ id: 1 }) };
  const session = { review: true, orderData: { total: 110, fulfilment: 'pickup' }, draft: {} };
  const reply = await customerReply({ session, text: 'yes', buttonId: 'confirm', from, config, brain, settings: { orders: 'auto' } });
  assert.match(reply, /Your order is confirmed ✅\nTotal to pay: \*GHS 110\*/);
  assert.match(reply, /0551234567/);
  assert.deepEqual(session.events, [{ kind: 'order' }]);
  assert.equal(session.paused, undefined, 'the bot keeps answering while they pay');
  // Approve mode (the default): the team checks first.
  const s2 = { review: true, orderData: { total: 110 }, draft: {} };
  assert.match(await customerReply({ session: s2, text: 'yes', from, config, brain, settings: {} }), /let me check it quick/);
  assert.equal(s2.pauseReason, 'order');
  // Waiting for payment: the claim goes to the team, not the AI.
  const s3 = { awaitingPayment: 5, draft: {} };
  assert.equal(await customerReply({ session: s3, text: 'I have paid', from, config, brain, assistant: async () => assert.fail() }), PAYMENT_THANKS);
  assert.equal(s3.events[0].kind, 'payment');
  // "Paid but it failed" is a problem for a person, not a claim.
  const s4 = { awaitingPayment: 5, draft: {} };
  await customerReply({ session: s4, text: 'I paid but my momo was deducted twice', from, config, brain });
  assert.equal(s4.pauseReason, 'attention');
});

test('hand-offs, waiting messages, automatic orders and payment screenshots reach the inbox', async () => {
  const brain = await brainFor();
  const sent = [];
  const alerts = [];
  const env = { KAPSO_PHONE_NUMBER_ID: '111111', KAPSO_STATE_FILE: ':memory:', KAPSO_API_KEY: 'test', KAPSO_WEBHOOK_SECRET: 's'.repeat(32) };
  let script;
  const bot = openKapso(config, env, { brain, debounceMs: 0, markRead: async () => {}, reminders: false, notify: async e => alerts.push(e),
    answer: async args => script(args), send: async (_, to, msg) => { sent.push(msg); return 'wamid.' + sent.length; } });
  const sign = raw => createHmac('sha256', env.KAPSO_WEBHOOK_SECRET).update(raw).digest('hex');
  let n = 0;
  const say = async (body, type = 'text') => {
    const message = type === 'image' ? { type: 'image', image: { id: 'm' } } : { type: 'text', text: { body } };
    const raw = Buffer.from(JSON.stringify({ phone_number_id: '111111', conversation: { contact_name: 'Ama' }, message: { id: 'w' + ++n, from, timestamp: Math.floor(Date.now() / 1000), kapso: { direction: 'inbound' }, ...message } }));
    bot.accept(raw, { 'x-webhook-event': 'whatsapp.message.received', 'x-webhook-signature': sign(raw) });
    await bot.idle();
  };
  // A customer asks for a person: one open item, updated by later messages.
  script = async ({ session, text }) => customerReply({ session, text, from, config, brain });
  await say('human');
  let [item] = await brain.inbox('open');
  assert.equal(item.kind, 'human');
  assert.equal(item.name, 'Ama');
  // The bot keeps answering while the team is on it, and the item shows the whole conversation.
  script = async ({ session, text }) => customerReply({ session, text, from, config, brain, assistant: async () => ({ reply: 'Yes, I’m here. Our team will be with you shortly.' }) });
  await say('are you there?');
  [item] = await brain.inbox('open');
  assert.deepEqual(item.history.slice(-2).map(m => m.content), ['are you there?', 'Yes, I’m here. Our team will be with you shortly.']);
  assert.match(sent.at(-1).text || sent.at(-1), /I’m here/);
  assert.equal(item.unread, 2);
  bot.resume(from);
  await brain.inboxUpdate(item.id, { status: 'done' });
  // Automatic mode: the order is opened as "waiting for payment" and the chat remembers it.
  script = async ({ session }) => { session.orderData = { total: 110, fulfilment: 'pickup', items: [] }; session.orderSummary = 'Ama · Store pickup · Total GHS 110'; (session.events ||= []).push({ kind: 'order' }); return 'Your order is confirmed ✅'; };
  await say('yes');
  const [order] = await brain.inbox('open');
  assert.equal(order.kind, 'order');
  assert.equal(order.stage, 'awaiting_payment');
  assert.equal(order.data.total, 110);
  assert.equal(bot.chat(from).awaitingPayment, order.id);
  assert.match(alerts.at(-1).text, /payment details sent/);
  // A photo while we wait is taken as the payment screenshot.
  await say('', 'image');
  assert.match(sent.at(-1).text || sent.at(-1), /confirm the payment/);
  const claimed = await brain.inboxGet(order.id);
  assert.equal(claimed.stage, 'payment_claimed');
  assert.match(alerts.at(-1).text, /PAYMENT TO CHECK/);
  // The admin panel finishes it: the chat forgets the basket and the payment wait.
  assert.equal(bot.update(from, { awaitingPayment: null, clearBasket: true }), true);
  assert.equal(bot.chat(from).awaitingPayment, undefined);
  assert.equal(bot.chat(from).orderData, undefined);
  await bot.close();
  await brain.close();
});
