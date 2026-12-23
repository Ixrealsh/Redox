import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { openBrain, connect } from '../brain.mjs';
import { humanize } from '../voice.mjs';
import { openKapso } from '../kapso.mjs';
import { customerReply, needsAttention } from '../whatsapp.mjs';
import { assist } from '../assistant.mjs';
import { createTelegramHandler } from '../telegram.mjs';
import { priceAnswer } from '../smart.mjs';

// The same SQL runs on real Postgres (PGlite here, Neon in production) and on SQLite.
async function backends() {
  const pg = new PGlite();
  return [
    ['postgres', { kind: 'pg', label: 'test postgres', query: async (text, params) => (await pg.query(text, params)).rows, close: () => pg.close() }],
    ['sqlite', await connect({ BRAIN_STATE_FILE: ':memory:' })],
  ];
}

test('the brain keeps settings, knowledge, training questions and customer memory on Postgres and SQLite', async () => {
  for (const [name, db] of await backends()) {
    const b = await openBrain({}, { db, flushMs: -1 });
    await assert.rejects(b.setSetting('whatsapp', 'maybe'), /on or/);
    assert.equal(await b.setSetting('whatsapp', 'OFF'), 'off', name);
    await assert.rejects(b.setSetting('colour', 'red'), /Unknown setting/);

    const printing = await b.teach('Printing: we print logos on tees and hoodies, minimum 10 pieces, ready in 3 to 5 days.');
    const hours = await b.teach('Shop hours: Monday to Saturday, 9am to 7pm.', { pinned: true });
    await b.teach('Gift cards come in GHS 100 and GHS 200.');
    assert.equal(printing.topic, 'Printing');
    const found = b.relevant('can you print my logo on 20 hoodies');
    assert.equal(found[0], 'Shop hours: Monday to Saturday, 9am to 7pm.', 'pinned notes always come first');
    assert.ok(found.some(n => n.startsWith('Printing:')));
    assert.ok(!found.some(n => n.includes('Gift')), 'unrelated notes stay out of the AI context');
    assert.equal((await b.pin(hours.id)).pinned, false);
    await b.forget(printing.id);
    assert.ok(!b.relevant('print logo hoodies').some(n => n.startsWith('Printing')));

    const q1 = await b.ask('Do you embroider caps?', { phone: '233500000001' });
    const q2 = await b.ask('do you embroider caps??', { phone: '233500000002' });
    assert.equal(q2.id, q1.id, 'the same question is merged, not duplicated');
    assert.equal(q2.asked, 2);
    assert.equal(q2.waiting.length, 2);
    assert.equal(b.directAnswer('do you embroider caps'), null);
    const answered = await b.answer(q1.id, 'Yes, we embroider caps from GHS 60, minimum 5 pieces.');
    assert.equal(answered.note.source, 'training');
    assert.equal((await b.questions('open')).length, 0);
    assert.match(b.directAnswer('Do you embroider caps?'), /GHS 60/, 'a trained answer needs no AI');
    assert.equal(b.directAnswer('do you sell caps'), null);

    const c = await b.customer('233500000001');
    c.name = 'Ama';
    b.learnFrom(c, 'I wear XL in black, chest 44', { town: 'Kasoa', items: [{ productSlug: 'heavy-hoodie' }] });
    c.messages = 3;
    b.touch(c.phone);
    await b.flush();
    const again = await openBrain({}, { db, flushMs: -1 });
    const back = await again.customer('233500000001');
    assert.equal(back.name, 'Ama', name);
    assert.deepEqual(back.profile, { sizes: ['XL'], colours: ['black'], chest: 44, towns: ['Kasoa'], liked: ['heavy hoodie'] });
    assert.equal(again.settings().whatsapp, 'off');
    assert.equal((await again.stats()).customers30d, 1);
    await again.close();
  }
});

test('every message sounds human: no dashes, no markdown, no stock AI phrases, at most three bold facts', () => {
  assert.equal(humanize('Certainly! The **Heavy Hoodie** — GHS 250 (Black · S–XL). Let me know if you have any other questions!'), 'The *Heavy Hoodie*, GHS 250 (Black · S to XL).');
  assert.equal(humanize('- Black L\n- White M'), 'Black L\nWhite M');
  assert.equal(humanize('Order RD-123 — Ama — 2026-12-20'), 'Order *RD-123*, Ama, 2026-12-20');
  assert.equal(humanize('Your T-shirt is ready - pickup at Kasoa, chest 36 - 38.'), 'Your T-shirt is ready, pickup at Kasoa, chest 36 to 38.');
  assert.equal(humanize('As an AI, I cannot see photos.'), 'I cannot see photos.');
  assert.equal(humanize('Tees are GHS 55, hoodies GHS 250, caps GHS 80 and joggers GHS 120.'), 'Tees are *GHS 55*, hoodies *GHS 250*, caps *GHS 80* and joggers GHS 120.');
  assert.equal(humanize('Delivery: GHS 15\nTotal: GHS 70'), 'Delivery: *GHS 15*\n*Total: GHS 70*');
  assert.equal(humanize('*a* *b* *c* *d*'), '*a* *b* *c* d');
  assert.equal(humanize('The **Tee** is GHS 5', { channel: 'plain' }), 'The Tee is GHS 5');
});

const env = { KAPSO_PHONE_NUMBER_ID: '111111', KAPSO_STATE_FILE: ':memory:', KAPSO_API_KEY: 'test', KAPSO_WEBHOOK_SECRET: 's'.repeat(32) };
const config = { botSecret: 'k'.repeat(32), storeUrl: 'https://example.org' };
const from = '233240000000';
const now = Date.now();
const event = (id, body) => ({ phone_number_id: '111111', conversation: { contact_name: 'Ama Mensah' },
  message: { id, from, timestamp: Math.floor(now / 1000), type: 'text', text: { body }, kapso: { direction: 'inbound' } } });
const post = (bot, body) => { const raw = Buffer.from(JSON.stringify(body)); return bot.accept(raw, { 'x-webhook-event': 'whatsapp.message.received', 'x-webhook-signature': createHmac('sha256', env.KAPSO_WEBHOOK_SECRET).update(raw).digest('hex') }); };
async function whatsappSetup({ assistant = async () => ({ reply: 'AI says hi' }), clock = () => now, ...options } = {}) {
  const brain = await openBrain({}, { db: await connect({ BRAIN_STATE_FILE: ':memory:' }), flushMs: -1 });
  const sent = [], alerts = [], seen = [];
  const bot = openKapso(config, env, { now: clock, debounceMs: 0, markRead: async () => {}, notify: async e => alerts.push(e), brain, reminders: false,
    answer: args => customerReply({ ...args, assistant: async a => { seen.push(a); return assistant(a); } }),
    send: async (_, to, msg) => { sent.push(typeof msg === 'string' ? msg : msg.text); return 'wamid.out' + sent.length; }, ...options });
  return { bot, brain, sent, alerts, seen };
}

test('complaints go straight to the admins, with the shop’s own handoff message and no AI call', async () => {
  assert.equal(needsAttention('my hoodie came torn'), 'Problem with an order');
  assert.equal(needsAttention('the tee came with a hole in it'), 'Problem with an order');
  assert.equal(needsAttention('which colours hold the print best'), undefined);
  assert.equal(needsAttention('I want a refund'), 'Refund or exchange request');
  assert.equal(needsAttention('I paid but no confirmation'), 'Payment problem');
  assert.equal(needsAttention('do you have black tees'), undefined);
  const t = await whatsappSetup({ assistant: async () => assert.fail('no AI for a complaint') });
  await t.brain.setSetting('handoff', 'Sorry about that! An admin is joining you now.');
  post(t.bot, event('1', 'the tee I received is damaged'));
  await t.bot.idle();
  assert.deepEqual(t.sent, ['Sorry about that! An admin is joining you now.']);
  assert.equal(t.alerts[0].kind, 'attention');
  assert.match(t.alerts[0].text, /ADMIN NEEDED/);
  assert.match(t.alerts[0].text, /Problem with an order/);
  assert.equal(t.bot.chat(from).paused, true);
  await t.bot.close();
});

test('a question the bot cannot answer becomes training, and the alert carries it to the admins', async () => {
  const t = await whatsappSetup({ assistant: async () => ({ handoff: { reason: 'Unknown answer', question: 'Do you embroider caps?' } }) });
  post(t.bot, event('1', 'do you embroider caps?'));
  await t.bot.idle();
  assert.match(t.sent[0], /check|confirm|find out/);
  assert.equal(t.alerts[0].kind, 'ask');
  assert.match(t.alerts[0].text, /^❓ THE BOT IS ASKING YOU[^]*Do you embroider caps\?/);
  const [q] = await t.brain.questions('open');
  assert.equal(q.question, 'Do you embroider caps?');
  assert.deepEqual(q.waiting.map(w => w.phone), [from]);
  assert.equal(t.alerts[0].questionId, q.id);
  assert.match(t.alerts[0].text, new RegExp(`Training question #${q.id}`));
  await t.bot.close();
});

test('with WhatsApp switched off, customers get nothing at all and every message reaches the admins', async () => {
  let off = true;
  const t = await whatsappSetup({ assistant: async () => (off ? assert.fail('bot is off') : { reply: 'AI says hi' }) });
  await t.brain.setSetting('whatsapp', 'off');
  post(t.bot, event('1', 'hello'));
  await t.bot.idle();
  post(t.bot, event('2', 'are you there?'));
  await t.bot.idle();
  assert.equal(t.sent.length, 0, 'off means nothing is sent');
  assert.deepEqual(t.alerts.map(a => a.kind), ['off', 'off']);
  assert.match(t.alerts[1].text, /are you there/);
  await t.brain.setSetting('whatsapp', 'on');
  off = false;
  post(t.bot, event('3', 'what do you sell'));
  await t.bot.idle();
  assert.equal(t.sent.at(-1), 'AI says hi');
  await t.bot.close();
});

test('admins are reminded once when a waiting customer gets no answer', async () => {
  let clock = now;
  const t = await whatsappSetup({ clock: () => clock });
  post(t.bot, event('1', 'I want to speak to a person'));
  await t.bot.idle();
  await t.bot.remind();
  assert.equal(t.alerts.length, 1, 'no reminder before the time is up');
  clock += 11 * 60000;
  await t.bot.remind();
  await t.bot.remind();
  assert.deepEqual(t.alerts.map(a => a.kind), ['human', 'reminder']);
  assert.match(t.alerts[1].text, /STILL WAITING/);
  await t.bot.close();
});

test('the bot remembers customers between chats and folds old turns into a short summary', async () => {
  const summaries = [];
  const t = await whatsappSetup({ summarize: async (turns, previous) => { summaries.push(turns.length); return `${previous} Likes black hoodies, size XL.`.trim(); } });
  for (let i = 0; i < 13; i++) { post(t.bot, event('m' + i, i === 0 ? 'I wear XL, black please' : 'message number ' + i)); await t.bot.idle(); }
  const memory = await t.brain.customer(from);
  assert.deepEqual(memory.profile.sizes, ['XL']);
  assert.equal(memory.name, 'Ama Mensah');
  assert.ok(memory.messages >= 13);
  assert.equal(summaries.length, 1, 'one summary call per dozen turns');
  assert.match(memory.summary, /Likes black hoodies/);
  assert.equal(t.bot.chat(from).history.length, 12, 'recent turns stay word for word');
  assert.equal(t.seen.at(-1).memory.summary, memory.summary, 'the assistant gets the memory');
  await t.bot.close();
});

const shelf = [
  { slug: 'plain-tee-230', name: '230gsm PLAIN TSHIRT', price: 55, stock: [['Black', 'M', 4], ['White', 'S', null]] },
  { slug: 'heavy-hoodie', name: 'Heavy Hoodie', price: 250, stock: [['Grey', 'XL', 3], ['Black', 'L', 2]] },
];
const search = async () => ({ total: 2, products: shelf.map(p => ({ ...p, stock: undefined, variants: p.stock.map(([color, size, quantity]) => ({ color, size, quantity, available: true })) })) });

test('answers it can give exactly cost no AI, and doubt goes to a person instead of a guess', async () => {
  assert.match(priceAnswer(shelf, 'how much is the hoodie'), /\*Heavy Hoodie\* is \*GHS 250\*\. We have it in grey and black, L and XL\./);
  assert.match(priceAnswer(shelf, 'price of hoodie in grey xl'), /yes, we have it in grey, size XL/);
  assert.equal(priceAnswer(shelf, 'how much is the hoodie or the tee'), undefined, 'comparisons go to the AI');
  assert.equal(priceAnswer(shelf, 'how much for delivery to Kasoa'), undefined);
  const brain = await openBrain({}, { db: await connect({ BRAIN_STATE_FILE: ':memory:' }), flushMs: -1 });
  const q = await brain.ask('Do you print on tote bags?');
  await brain.answer(q.id, 'Yes, tote bags from GHS 40 each.');
  const taught = await assist({ customer: true, message: 'do you print on tote bags', config, search, brain, generate: async () => assert.fail('no AI') });
  assert.equal(taught.reply, 'Yes, tote bags from GHS 40 each.');
  const unsure = await assist({ customer: true, message: 'do you open on public holidays', config, search, brain,
    generate: async () => '{"action":"reply","reply":"I\'m not sure about public holidays."}' });
  assert.deepEqual(unsure.handoff, { reason: 'The bot could not answer this', question: 'do you open on public holidays' });
  let context;
  await assist({ customer: true, message: 'is the hoodie warm', config, search, brain, memory: { profile: { sizes: ['XL'] }, summary: 'Bought a tee in May.' },
    generate: async ({ storeContext }) => { context = storeContext; return '{"action":"reply","reply":"Very warm."}'; } });
  assert.deepEqual(context.customerMemory, { usualSizes: ['XL'], earlierChats: 'Bought a tee in May.' });
  assert.ok(Array.isArray(context.otherProducts) && context.otherProducts.every(p => typeof p === 'string'), 'the rest of the shelf is names and prices only');
  assert.equal(context.liveShelf, undefined);
});

async function telegram({ whatsapp, request = async () => ({}) } = {}) {
  const sent = [], calls = [];
  let id = 100;
  const state = { users: {} };
  {
    const brain = await openBrain({}, { db: await connect({ BRAIN_STATE_FILE: ':memory:' }), flushMs: -1 });
    const handler = createTelegramHandler({ state, save: async () => {}, config: {}, adminIds: ['7'], whatsapp, brain,
      request: async (...args) => { calls.push(args); return request(...args); },
      api: async (method, body) => { sent.push({ method, body }); return { message_id: ++id }; } });
    let mid = 0;
    const message = (text, replyTo) => handler({ message: { message_id: ++mid, text, from: { id: 7 }, chat: { id: 7, type: 'private' }, ...(replyTo ? { reply_to_message: { message_id: replyTo } } : {}) } });
    const click = data => handler({ callback_query: { id: 'q', data, from: { id: 7 }, message: { chat: { id: 7, type: 'private' } } } });
    const last = () => sent.filter(s => s.method === 'sendMessage').at(-1).body;
    return { brain, state, sent, calls, message, click, last };
  }
}

test('admins control the bot from Telegram: switch, settings, teaching and training answers', async () => {
  const delivered = [];
  const whatsapp = { sendTo: async (phone, text) => delivered.push([phone, text]), chat: () => ({}), resume: () => true, status: () => ({ lastWebhook: null }), list: () => [] };
  const t = await telegram({ whatsapp });
  await t.message('/bot off');
  assert.match(t.last().text, /WhatsApp bot is OFF/);
  assert.equal(t.brain.settings().whatsapp, 'off');
  await t.message('/bot');
  assert.match(t.last().text, /WhatsApp answers: OFF/);
  await t.message('/set reminder 15');
  assert.equal(t.brain.settings().reminder, '15');
  await t.message('/teach Hours: we open 9am to 7pm, Monday to Saturday.');
  assert.match(t.last().text, /Learned \(#1\)/);
  await t.message('/knowledge');
  assert.match(t.last().text, /#1 Hours: we open 9am/);
  const q = await t.brain.ask('Do you deliver on Sundays?', { phone: from });
  await t.message('/questions');
  assert.match(t.last().text, new RegExp(`#${q.id} \\(1×`));
  await t.message(`/answer ${q.id} No, we deliver Monday to Saturday.`);
  assert.deepEqual(delivered, [[from, 'No, we deliver Monday to Saturday.']]);
  assert.match(t.last().text, /Learned/);
  assert.match(t.brain.directAnswer('do you deliver on sundays'), /Monday to Saturday/);
  await t.message('/note 233240000000 prefers pickup');
  await t.message('/customer 233240000000');
  assert.match(t.last().text, /Team notes: prefers pickup/);
});

test('replying to a training alert answers the customer and offers to teach the bot', async () => {
  const delivered = [];
  const whatsapp = { sendTo: async (phone, text) => delivered.push([phone, text]), chat: () => ({}), resume: () => true, status: () => ({}), list: () => [] };
  const t = await telegram({ whatsapp });
  const q = await t.brain.ask('Can I pay on delivery?', { phone: from });
  t.state.waAlerts = { 55: from };
  t.state.waAlertQuestions = { 55: q.id };
  await t.message('Yes, cash on delivery is fine within Accra.', 55);
  assert.deepEqual(delivered, [[from, 'Yes, cash on delivery is fine within Accra.']]);
  const offer = t.last();
  assert.match(offer.text, new RegExp(`question #${q.id}`));
  const learn = offer.reply_markup.inline_keyboard.flat().find(b => b.callback_data?.startsWith('learn:'));
  await t.click(learn.callback_data);
  assert.match(t.last().text, /Learned/);
  assert.match(t.brain.directAnswer('can I pay on delivery'), /cash on delivery/);
  await t.click(learn.callback_data);
  assert.match(t.last().text, /expired/, 'a button only works once');
});

test('website changes from Telegram need a Confirm press, and Cancel changes nothing', async () => {
  const t = await telegram({ request: async (_, path, body) => (body ? { message: `RD-12: Order marked as shipped.` } : {}) });
  await t.message('/ship RD-12');
  const ask = t.last();
  assert.match(ask.text, /Change order <b>RD-12<\/b> to Shipped\?/);
  assert.equal(t.calls.length, 0, 'nothing is sent before Confirm');
  const [confirm, cancel] = ask.reply_markup.inline_keyboard.at(-1);
  await t.click(cancel.callback_data);
  assert.match(t.last().text, /Nothing was changed/);
  await t.click(confirm.callback_data);
  assert.match(t.last().text, /expired/);
  await t.message('/setstatus 12 delivered');
  const again = t.last().reply_markup.inline_keyboard.at(-1)[0];
  await t.click(again.callback_data);
  assert.deepEqual(t.calls[0].slice(1), ['/api/integrations/admin', { action: 'status', orderId: 12, status: 'Delivered' }]);
  await t.message('/stock tee black L');
  assert.match(t.last().text, /Use \/stock product colour size count/);
});

test('clear admin requests are understood without AI, and vague ones are left to it', async () => {
  const { adminShortcut, adminReport } = await import('../assistant.mjs');
  assert.equal(adminShortcut('mark RD-1296 as shipped').change.status, 'Shipped');
  assert.equal(adminShortcut('please set order 55 to delivered').change.orderId, 55);
  assert.equal(adminShortcut('cancel RD-9').change.status, 'Cancelled');
  assert.deepEqual(adminShortcut('how much did we sell this week?').view, { view: 'summary', range: 'week' });
  assert.deepEqual(adminShortcut('show pending orders').view, { view: 'orders', range: 'week', limit: '15', status: 'Pending' });
  for (const vague of ['mark it as shipped', 'how much is the hoodie', 'what did Ama order']) assert.equal(adminShortcut(vague), undefined, vague);
  assert.match(adminReport({ range: 'week', summary: { revenue: 121063.86, paidOrders: 190, orders: 285, byStatus: { Delivered: 142 }, lowStock: [] } }), /^Sales this week: GHS 121,063\.86 from 190 paid orders/);
  let asked = false;
  const r = await assist({ message: 'mark RD-12 as delivered', history: [], config, generate: async () => { asked = true; } });
  assert.equal(r.adminAction.status, 'Delivered');
  assert.equal(asked, false);
});
