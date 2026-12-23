import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { openKapso } from '../kapso.mjs';
import { openBrain } from '../brain.mjs';
import { conversationMessages, messageBody } from '../kapso-api.mjs';
import { createTelegramHandler } from '../telegram.mjs';
import { attendRequest, matchCustomers } from '../find-customer.mjs';
import { attendance } from '../attend.mjs';
import { runAdminAction } from '../admin-api.mjs';

const env = { KAPSO_API_KEY: 'k', KAPSO_PHONE_NUMBER_ID: '123', KAPSO_WEBHOOK_SECRET: 's'.repeat(40), KAPSO_STATE_FILE: ':memory:' };
const config = { storeUrl: 'https://example.org', storeSecret: 'x'.repeat(40), botSecret: 'b'.repeat(40) };
const yaw = 'GH.1000000000000001';
const ama = '233240000000';

async function setup(options = {}) {
  const brain = await openBrain({ BRAIN_STATE_FILE: ':memory:' }, { flushMs: -1 });
  const sent = [], tg = [], alerts = [];
  const bot = openKapso(config, env, { brain, debounceMs: 0, staffWaitMs: 0, alertWaitMs: 60000, markRead: async () => {}, reminders: false, readMedia: null, answer: async ({ text }) => 'Reply to ' + text,
    notify: async a => alerts.push(a), send: async (_, to, m) => { sent.push({ to, text: typeof m === 'string' ? m : m.text }); return 'o' + sent.length; }, ...options });
  let n = 0;
  const post = async (kind, message, conversation) => {
    const raw = Buffer.from(JSON.stringify({ phone_number_id: '123', conversation, message: { id: 'm' + ++n, timestamp: Math.floor(Date.now() / 1000), type: 'text', ...message } }));
    assert.equal(bot.accept(raw, { 'x-webhook-event': 'whatsapp.message.' + kind, 'x-webhook-signature': createHmac('sha256', env.KAPSO_WEBHOOK_SECRET).update(raw).digest('hex') }), 200);
    await bot.idle();
  };
  // Exactly as WhatsApp sends it for someone with a username: no number anywhere.
  const yawSays = (body, more = {}) => post('received', { from: null, from_user_id: yaw, username: 'yaw_demo', text: { body }, kapso: { direction: 'inbound' }, ...more },
    { id: 'conv-1', phone_number: null, business_scoped_user_id: yaw, username: 'yaw_demo', contact_name: 'Yaw Demo🎤' });
  const amaSays = body => post('received', { from: ama, from_user_id: 'GH.77', text: { body }, kapso: { direction: 'inbound' } }, { id: 'conv-2', phone_number: ama, business_scoped_user_id: 'GH.77', contact_name: 'Ama Serwaa' });
  let id = 100;
  const api = async (method, body) => { tg.push({ method, body }); return { message_id: method === 'editMessageText' ? body.message_id : ++id }; };
  const handle = createTelegramHandler({ state: { users: {} }, save: async () => {}, api, config, adminIds: ['7'], whatsapp: bot, brain, writer: async () => 'x', assistant: async () => ({ reply: 'assistant' }) });
  const type = async (text, reply) => { await handle({ message: { message_id: ++id, text, from: { id: 7 }, chat: { id: 7, type: 'private' }, ...(reply ? { reply_to_message: reply } : {}) } }); await bot.idle(); };
  const tap = async data => { await handle({ callback_query: { id: 'q', data, from: { id: 7 }, message: { message_id: 555, chat: { id: 7, type: 'private' } } } }); await bot.idle(); };
  const last = () => tg.filter(s => ['sendMessage', 'editMessageText'].includes(s.method)).at(-1).body;
  const buttons = () => (last().reply_markup?.inline_keyboard || []).flat().map(b => b.callback_data);
  return { brain, bot, sent, alerts, post, yawSays, amaSays, type, tap, last, buttons, close: async () => { await bot.close(); await brain.close(); } };
}

test('a customer whose number is hidden is received, and answered on their WhatsApp ID', async () => {
  const t = await setup();
  await t.yawSays('Trucker caps?');
  assert.deepEqual(t.sent, [{ to: yaw, text: 'Reply to Trucker caps?' }]);
  assert.equal(t.bot.info('@YAW_demo').name, 'Yaw Demo🎤');
  assert.deepEqual(messageBody(yaw, 'hi').recipient, yaw);
  assert.equal('to' in messageBody(yaw, 'hi'), false);
  assert.equal(messageBody(ama, 'hi').to, ama);
  // The admin panel can write to them too.
  assert.equal((await runAdminAction({ action: 'send', phone: yaw, text: 'From the panel' }, { whatsapp: t.bot, brain: t.brain })).status, 200);
  assert.deepEqual(t.sent.at(-1), { to: yaw, text: 'From the panel' });
  await t.close();
});

test('“@yaw_demo attend to this person for me”', async () => {
  const t = await setup();
  await t.tap('p:off');
  await t.yawSays('Trucker caps?');
  await t.amaSays('hello');
  assert.equal(t.sent.length, 0);
  await t.type('@yaw_demo attend to this person for me');
  assert.deepEqual(t.sent, [{ to: yaw, text: 'Reply to Trucker caps?' }], 'their waiting question is answered');
  assert.deepEqual(attendance(t.brain.settings()), { mode: 'only', only: [yaw], stopped: [] });
  assert.match(t.last().text, /Yaw Demo🎤 \(?·? ?@yaw_demo|👤 Yaw Demo🎤 · @yaw_demo/);
  await t.amaSays('hello?');
  assert.equal(t.sent.length, 1, 'nobody else is answered');
  await t.type('Attend to this guy +233 24 000 0000');
  assert.equal(t.sent.at(-1).to, ama);
  assert.deepEqual(attendance(t.brain.settings()).only, [yaw, ama]);
  await t.type('stop attending to yaw');
  assert.deepEqual(attendance(t.brain.settings()), { mode: 'only', only: [ama], stopped: [yaw] });
  const count = t.sent.length;
  await t.yawSays('there?');
  assert.equal(t.sent.length, count);
  // By name, with what to do.
  await t.type('attend to Yaw Demo, offer him the caps at 45 each');
  assert.match((await t.brain.customer(yaw)).profile.brief, /caps at 45 each/);
  assert.equal(t.sent.at(-1).to, yaw);
  await t.close();
});

test('unknown and shared names are never guessed; a name works on the buttons too', async () => {
  const t = await setup();
  await t.tap('p:off');
  await t.yawSays('I am from Tamale');
  await t.type('Attend to the Tamale guy');
  assert.match(t.last().text, /Nobody on WhatsApp is called “tamale”[^]*mentioned/);
  assert.ok(t.buttons().includes('p:oa:' + yaw));
  await t.type('attend to Zebediah');
  assert.match(t.last().text, /can’t find “zebediah”/);
  assert.ok(t.buttons().includes('p:only'));
  assert.equal(attendance(t.brain.settings()).mode, 'off');
  assert.equal(t.sent.length, 0);
  await t.type('How can I let you attend to someone?');
  assert.ok(t.buttons().includes(`p:pt:${yaw}:0`));
  await t.type('yaw');
  assert.deepEqual(attendance(t.brain.settings()).only, [yaw]);
  // An ordinary question under the list still reaches the assistant.
  await t.tap('p:only');
  await t.type('how many hoodies do we have left?');
  assert.equal(t.last().text, 'Assistant');
  await t.close();
});

test('the same person keeps one chat when their number shows up later or disappears', async () => {
  const t = await setup();
  await t.amaSays('one');
  await t.post('received', { from_user_id: 'GH.77', text: { body: 'two' }, kapso: { direction: 'inbound' } }, { id: 'conv-2', phone_number: null, business_scoped_user_id: 'GH.77', username: 'ama.s' });
  assert.deepEqual(t.sent.map(s => s.to), [ama, ama]);
  await t.yawSays('three');
  await t.post('received', { from: '233550000000', from_user_id: yaw, text: { body: 'four' }, kapso: { direction: 'inbound' } }, { id: 'conv-1', phone_number: '233550000000', business_scoped_user_id: yaw });
  assert.equal(t.sent.at(-1).to, yaw);
  assert.equal(t.bot.chats().length, 2);
  assert.equal(t.bot.info('233550000000').phone, yaw);
  await t.close();
});

test('staff replies to a hidden number count as attending; deleted messages do not', async () => {
  const t = await setup();
  await t.tap('p:off');
  await t.yawSays('how much are the caps');
  const to = { to: null, to_user_id: yaw, timestamp: Math.floor(Date.now() / 1000) + 20, kapso: { direction: 'outbound', origin: 'business_app', content: '[Revoke message]' } };
  await t.post('sent', { ...to, type: 'revoke' }, { id: 'conv-1', phone_number: null, business_scoped_user_id: yaw });
  assert.equal(t.bot.info(yaw).history.length, 1);
  await t.post('sent', { ...to, text: { body: '45 each' } }, { id: 'conv-1', phone_number: null, business_scoped_user_id: yaw });
  assert.equal(t.bot.info(yaw).history.at(-1).staff, true);
  assert.equal(t.bot.info(yaw).waiting, 0);
  await t.close();
});

test('people who wrote before the bot knew them are read from WhatsApp and can be given access', async () => {
  const at = new Date(Date.now() - 600000);
  const t = await setup({
    fetchChats: async () => [{ id: 'conv-1', phone_number: null, business_scoped_user_id: yaw, username: 'yaw_demo', contact_name: 'Yaw Demo🎤', last_active_at: at.toISOString(), kapso: { last_inbound_at: at.toISOString() } }],
    fetchHistory: async (_, who, conversation) => { assert.deepEqual([who, conversation], [yaw, 'conv-1']); return [{ id: 'w1', type: 'text', text: { body: 'Do you have trucker caps' }, timestamp: String(Math.floor(at / 1000)), from_user_id: yaw, kapso: { direction: 'inbound' } }]; },
  });
  await t.tap('p:off');
  await t.type('attend to @yaw_demo');
  assert.deepEqual(t.sent, [{ to: yaw, text: 'Reply to Do you have trucker caps' }]);
  await t.close();
});

test('another customer’s messages are never read as theirs', async () => {
  const urls = [];
  const fetcher = async url => { urls.push(url); return { ok: true, status: 200, json: async () => ({ data: [{ id: '1', from_user_id: yaw }, { id: '2', from_user_id: 'GH.999' }, { id: '3', to_user_id: yaw }] }) }; };
  assert.deepEqual((await conversationMessages(env, '123', yaw, 20, fetcher, 'conv-1')).map(m => m.id), ['1', '3']);
  assert.match(urls[0], /conversation_id=conv-1/);
  assert.deepEqual(await conversationMessages(env, '123', yaw, 20, fetcher), []);
  assert.equal(urls.length, 1);
});

test('what counts as a request about who to attend to', () => {
  for (const text of ['do you have black hoodies', 'please attend to me', 'how much is delivery to Kumasi', 'RD-123', '0241234567', 'help me reply this customer']) assert.equal(attendRequest(text), null, text);
  assert.equal(attendRequest("don't attend to Kofi").action, 'stop');
  assert.equal(attendRequest('attend to only Kofi').only, true);
  assert.equal(attendRequest('take over @a.b_c').username, 'a.b_c');
  const chats = [{ name: '𝓐𝓶𝓪 ✨', phone: '1' }, { name: 'Ama Serwaa', phone: '2' }, { name: 'Amanda', phone: '3' }];
  assert.deepEqual(matchCustomers(chats, 'ama serwaa').people.map(c => c.phone), ['2']);
  assert.deepEqual(matchCustomers(chats, 'ama').people.map(c => c.phone), ['1']);
  assert.equal(matchCustomers(chats, 'am').people.length, 3);
});
