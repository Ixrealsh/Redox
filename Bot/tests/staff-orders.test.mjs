import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { staffInstruction } from '../staff-orders.mjs';
import { openKapso } from '../kapso.mjs';

test('the team’s instructions are recognised; everyday staff messages are not', () => {
  assert.deepEqual(staffInstruction('Payment received u can create the order now'), { kind: 'paid' });
  assert.deepEqual(staffInstruction('Payment received ✅'), { kind: 'paid' });
  assert.deepEqual(staffInstruction('We have received the money on MTN'), { kind: 'paid', paymentMethod: 'MOMO', momoNetwork: 'MTN' });
  assert.deepEqual(staffInstruction('Bank transfer received, create the order'), { kind: 'paid', paymentMethod: 'BANK' });
  assert.deepEqual(staffInstruction('momo has been received'), { kind: 'paid', paymentMethod: 'MOMO' });
  assert.deepEqual(staffInstruction('Send them the payment details'), { kind: 'approve' });
  assert.deepEqual(staffInstruction('Order approved'), { kind: 'approve' });
  for (const text of ['Payment not received yet', 'Once payment is received we will send it', 'Have you received the payment?', 'Please confirm your order',
    'You can place the order on our website', 'We will process your order', 'I have not seen the money', 'Yes, the rider just left', 'It is GHS 30.']) {
    assert.equal(staffInstruction(text), null, text);
  }
});

const env = { KAPSO_PHONE_NUMBER_ID: '123456789', KAPSO_STATE_FILE: ':memory:', KAPSO_API_KEY: 'test', KAPSO_WEBHOOK_SECRET: 's'.repeat(32) };
const config = { botSecret: 'k'.repeat(32), storeUrl: 'https://example.org' };
const from = '233240000000';
const now = Date.now();
function post(bot, body, type = 'received') {
  const raw = Buffer.from(JSON.stringify(body));
  return bot.accept(raw, { 'x-webhook-event': 'whatsapp.message.' + type, 'x-webhook-signature': createHmac('sha256', env.KAPSO_WEBHOOK_SECRET).update(raw).digest('hex') });
}
const customer = (id, body) => ({ phone_number_id: env.KAPSO_PHONE_NUMBER_ID, message: { id, from, timestamp: Math.floor(now / 1000), type: 'text', text: { body }, kapso: { direction: 'inbound' } } });
const fromPhone = (id, body, seconds = 60) => ({ phone_number_id: env.KAPSO_PHONE_NUMBER_ID, message: { id, to: from, timestamp: Math.floor(now / 1000) + seconds, type: 'text', text: { body }, kapso: { direction: 'outbound', origin: 'business_app' } } });

function setup(website, { inboxFails = 0 } = {}) {
  const sent = [], alerts = [], calls = [], inbox = [];
  const brain = {
    settings: () => ({}), business: () => ({ momoNetwork: 'MTN', momoNumber: '0551234567', momoName: 'Redox DesignX' }),
    customer: async () => { throw new Error('no memory here'); }, chatSave: () => {}, chatsSince: async () => [], chatsPrune: async () => {},
    inboxOpen: async item => { if (inboxFails-- > 0) throw new Error('database down'); inbox.push(item); return { id: 41, ...item }; }, inboxTouch: async () => {}, inboxUpdate: async (id, patch) => { inbox.push({ id, ...patch }); return { id }; }, inboxGet: async id => ({ id }),
  };
  // The customer reaches the order summary and says yes: the order waits for the team's go-ahead.
  const answer = async ({ session, text }) => {
    if (text !== 'yes place it') return 'Reply to ' + text;
    Object.assign(session, { orderData: { total: 150, items: [{ name: 'Summer Patch Tee', color: 'Black', size: 'L', quantity: 1 }] }, orderSummary: 'Ama · Summer Patch Tee Black L ×1\nTotal: GHS 150',
      paused: true, pauseReason: 'order', handedOff: 'order', orderPending: true });
    return 'Thanks! Our team will check your order and send the payment details here.';
  };
  const bot = openKapso(config, env, { now: () => now, debounceMs: 0, staffWaitMs: 0, markRead: async () => {}, reminders: false, brain, answer, readMedia: null, orderRetryMs: 5,
    notify: async a => alerts.push(a),
    request: async (_, path, body) => { calls.push({ path, body }); return website(body); },
    send: async (_, to, msg) => { sent.push(typeof msg === 'string' ? msg : msg.text); return 'out-' + sent.length; } });
  return { bot, sent, alerts, calls, inbox };
}

test('"Payment received, you can create the order now" in the chat: the order is created and the customer gets the number', async () => {
  const t = setup(() => ({ ok: true, orderRef: 'RD-140', message: 'Payment received ✅ Thank you, Ama!\nYour order number is *RD-140*.', smsSent: true, paymentMethod: 'MOMO', momoNetwork: 'MTN' }));
  post(t.bot, customer('c1', 'yes place it'));
  await t.bot.idle();
  assert.equal(t.bot.chat(from).orderItem, 41);
  // The team gives the go-ahead from the phone: the bot sends the payment details.
  post(t.bot, fromPhone('s1', 'Order approved, send them the payment details'), 'sent');
  await t.bot.idle();
  assert.match(t.sent.at(-1), /Your order is confirmed ✅[^]*Total to pay: \*GHS 150\*[^]*0551234567/);
  assert.equal(t.bot.chat(from).awaitingPayment, 41);
  assert.equal(t.bot.chat(from).orderPending, undefined);
  // The money came in.
  post(t.bot, fromPhone('s2', 'Payment received u can create the order now', 120), 'sent');
  await t.bot.idle();
  assert.deepEqual(t.calls.at(-1), { path: '/api/integrations/orders', body: { action: 'whatsapp-paid', inboxId: 41, phone: from } });
  assert.match(t.sent.at(-1), /order number is \*RD-140\*/);
  assert.match(t.alerts.at(-1).text, /Order RD-140 created as paid \(MTN MoMo\)/);
  // The chat is back to normal and the bot keeps attending.
  const chat = t.bot.chat(from);
  for (const field of ['awaitingPayment', 'orderItem', 'orderData', 'orderPending', 'hold', 'waitTeam']) assert.equal(chat[field], undefined, field);
  assert.equal(chat.paused, false);
  post(t.bot, customer('c2', 'Thanks! When will it arrive?'));
  await t.bot.idle();
  assert.equal(t.sent.at(-1), 'Reply to Thanks! When will it arrive?');
  await t.bot.close();
});

test('the same words with no order waiting, or a website refusal, never create anything behind the team’s back', async () => {
  const t = setup(() => { throw new Error('Choose the MoMo network the money came from.'); });
  post(t.bot, customer('c1', 'hi'));
  await t.bot.idle();
  post(t.bot, fromPhone('s1', 'Payment received'), 'sent');
  await t.bot.idle();
  assert.equal(t.calls.length, 0);
  post(t.bot, customer('c2', 'yes place it'));
  await t.bot.idle();
  post(t.bot, fromPhone('s2', 'Payment received on Telecel', 120), 'sent');
  await t.bot.idle();
  assert.deepEqual(t.calls.at(-1).body, { action: 'whatsapp-paid', inboxId: 41, phone: from, paymentMethod: 'MOMO', momoNetwork: 'Telecel' });
  assert.equal(t.alerts.at(-1).kind, 'undone');
  assert.match(t.alerts.at(-1).text, /could not be created: Choose the MoMo network[^]*Payment received/);
  // Nothing was cleared: the order still waits for the team.
  assert.equal(t.bot.chat(from).orderItem, 41);
  await t.bot.close();
});

test('an admin-panel reply with the instruction works the same way', async () => {
  const t = setup(() => ({ ok: true, orderRef: 'RD-7', message: 'Your order number is *RD-7*.', paymentMethod: 'BANK' }));
  post(t.bot, customer('c1', 'yes place it'));
  await t.bot.idle();
  await t.bot.sendTo(from, 'Bank transfer received, thank you! Creating your order now.');
  await t.bot.idle();
  assert.equal(t.calls.at(-1).body.paymentMethod, 'BANK');
  assert.equal(t.sent.at(-1), 'Your order number is *RD-7*.');
  await t.bot.close();
});

test('typos, a bare "Confirmed" and a quick reply sent seconds later still move the order on', async () => {
  for (const text of ['Received', 'reeived', 'ok recieved thanks', 'Payment recieved ✅', 'momo rcvd', 'Received, thanks boss', 'we have recived the payment']) {
    assert.equal(staffInstruction(text)?.kind, 'paid', text);
  }
  assert.deepEqual(staffInstruction('Confirmed ✅'), { kind: 'confirm' });
  assert.equal(staffInstruction('received your order, will deliver tomorrow'), null);
  const t = setup(() => ({ ok: true, orderRef: 'RD-9', message: 'Your order number is *RD-9*.', paymentMethod: 'MOMO', momoNetwork: 'MTN' }));
  post(t.bot, customer('c1', 'yes place it'));
  await t.bot.idle();
  // "Confirmed" while the order waits for the go-ahead: the payment details go out.
  post(t.bot, fromPhone('s1', 'Confirmed ✅'), 'sent');
  await t.bot.idle();
  assert.match(t.sent.at(-1), /Your order is confirmed ✅[^]*0551234567/);
  assert.equal(t.bot.chat(from).awaitingPayment, 41);
  // "Go ahead" to a customer who asks whether to pay now is never taken as "paid".
  post(t.bot, fromPhone('s1b', 'Go ahead 👍', 100), 'sent');
  await t.bot.idle();
  assert.equal(t.calls.filter(c => c.body.action === 'whatsapp-paid').length, 0);
  // The customer says they paid; a team member answers with a quick reply three seconds later.
  // That speed looks like the WhatsApp Business app's automatic greeting, but an instruction is never ignored.
  post(t.bot, { ...customer('c2', 'I have paid'), message: { ...customer('c2', 'I have paid').message, timestamp: Math.floor(now / 1000) + 200 } });
  await t.bot.idle();
  post(t.bot, fromPhone('s2', 'Payment reeived ✅ thank you, we are processing your order now', 203), 'sent');
  await t.bot.idle();
  assert.equal(t.calls.at(-1).body.action, 'whatsapp-paid');
  assert.equal(t.sent.at(-1), 'Your order number is *RD-9*.');
  // "Received" again once the order is done: nothing more is created and no one is bothered.
  const alerts = t.alerts.length;
  post(t.bot, fromPhone('s3', 'Received, thanks', 300), 'sent');
  await t.bot.idle();
  assert.equal(t.calls.filter(c => c.body.action === 'whatsapp-paid').length, 1);
  assert.equal(t.alerts.length, alerts);
  await t.bot.close();
});

test('"received" in a chat with no order tells the team rather than leaving them waiting', async () => {
  const t = setup(() => ({ ok: true }));
  post(t.bot, customer('c1', 'hi'));
  await t.bot.idle();
  post(t.bot, fromPhone('s1', 'Payment received'), 'sent');
  await t.bot.idle();
  assert.equal(t.calls.length, 0);
  assert.equal(t.alerts.at(-1).kind, 'undone');
  assert.match(t.alerts.at(-1).text, /no order the bot put together[^]*admin panel/);
  await t.bot.close();
});

test('a website that is slow to wake is tried again, and a missing inbox item is made first', async () => {
  let tries = 0;
  const t = setup(() => { if (++tries === 1) throw new TypeError('fetch failed'); return { ok: true, orderRef: 'RD-12', message: 'Your order number is *RD-12*.', paymentMethod: 'MOMO', momoNetwork: 'MTN' }; }, { inboxFails: 1 });
  // Saving the order to the admin inbox failed (a database hiccup): the order has no inbox item.
  post(t.bot, customer('c1', 'yes place it'));
  await t.bot.idle();
  assert.ok(t.bot.chat(from).orderData);
  assert.equal(t.bot.chat(from).orderItem, undefined);
  // The team says it is paid: the item is made now, and the website is asked again until it answers.
  post(t.bot, fromPhone('s1', 'Payment received'), 'sent');
  await t.bot.idle();
  assert.equal(t.inbox[0].kind, 'order');
  assert.equal(tries, 2);
  assert.deepEqual(t.calls.at(-1).body, { action: 'whatsapp-paid', inboxId: 41, phone: from });
  assert.equal(t.sent.at(-1), 'Your order number is *RD-12*.');
  assert.match(t.alerts.at(-1).text, /Order RD-12 created as paid/);
  await t.bot.close();
});
