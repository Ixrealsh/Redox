import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { assist } from '../assistant.mjs';
import { openKapso } from '../kapso.mjs';
import { customerReply, teamAttending } from '../whatsapp.mjs';

const config = { storeUrl: 'https://example.org', storeSecret: 's'.repeat(32), botSecret: 'k'.repeat(32) };
const products = [{ slug: 'tee', name: 'Plain Tee', price: 55, variants: [{ color: 'Black', size: 'L', quantity: 4, available: true }] }];
const search = async () => ({ total: 1, products });
const business = { momoNetwork: 'MTN', momoNumber: '0551234567', momoName: 'Redox' };

test('the AI knows when the team is attending and what they said, and stays with it', async () => {
  const session = { paused: true, pauseReason: 'attention', attentionNote: 'Delivery problem\nmore', takeoverAt: Date.now(),
    history: [{ role: 'user', content: 'my order is late' }, { role: 'assistant', content: 'Sorry! The rider left at 2, it will reach you by 5.', staff: true, seq: 3 }] };
  assert.deepEqual(teamAttending(session), { about: 'Delivery problem', lastTeamMessages: ['Sorry! The rider left at 2, it will reach you by 5.'] });
  assert.equal(teamAttending({ history: [] }), undefined, 'nobody from the team involved');
  let seen;
  const reply = await customerReply({ session, text: 'ok, also do you have black tees in L?', from: '233240000000', config, brain: { business: () => business },
    assistant: async args => { seen = args; return { reply: 'Yes, the *Plain Tee* in black L is GHS 55. Our team is on the delivery.' }; } });
  assert.match(reply, /Plain Tee/);
  assert.equal(seen.teamAttending.about, 'Delivery problem');
  // A reply saying the team is on it is right while they attend: it is sent, not turned into another hand-off.
  const r = await assist({ customer: true, message: 'any update?', history: session.history, config, search, teamAttending: teamAttending(session),
    generate: async ({ storeContext }) => { assert.equal(storeContext.teamAttending.about, 'Delivery problem'); return '{"action":"reply","reply":"Our team is checking with the rider and will update you here."}'; } });
  assert.equal(r.reply, 'Our team is checking with the rider and will update you here.');
});

test('while the team checks an order, payment details wait for their approval', async () => {
  const session = { paused: true, pauseReason: 'order', orderPending: true, draft: {} };
  const brain = { business: () => business };
  const wait = await customerReply({ session, text: 'how do I pay?', from: '233240000000', config, brain, settings: { orders: 'approve' }, assistant: async () => assert.fail('no AI') });
  assert.match(wait, /Still checking your order/);
  assert.doesNotMatch(wait, /0551234567/);
  // The AI does not get the payment details either.
  let facts;
  await assist({ customer: true, message: 'is the tee cotton?', history: [], config, search, brain, teamAttending: { orderPending: true },
    generate: async ({ storeContext }) => { facts = storeContext.shopFacts; return '{"action":"reply","reply":"Yes, 100% cotton."}'; } });
  assert.equal(facts?.payment, undefined);
});

const env = { KAPSO_PHONE_NUMBER_ID: '123456789', KAPSO_STATE_FILE: ':memory:', KAPSO_API_KEY: 'test', KAPSO_WEBHOOK_SECRET: 's'.repeat(32) };
const from = '233240000000';
function post(bot, body, type = 'received') {
  const raw = Buffer.from(JSON.stringify(body));
  return bot.accept(raw, { 'x-webhook-event': 'whatsapp.message.' + type, 'x-webhook-signature': createHmac('sha256', env.KAPSO_WEBHOOK_SECRET).update(raw).digest('hex') });
}

test('the learner never takes the bot\'s own replies during a hand-off for the team\'s', async () => {
  let clock = Date.now();
  const sent = [];
  const bot = openKapso(config, env, { now: () => clock, debounceMs: 0, staffWaitMs: 0, markRead: async () => {}, reminders: false,
    send: async (_, to, msg) => { sent.push(msg); return 'out-' + sent.length; },
    answer: async ({ session, text }) => customerReply({ session, text, from, config, assistant: async () => ({ reply: 'The tee is GHS 55.' }) }) });
  let n = 0;
  const say = async body => { post(bot, { phone_number_id: env.KAPSO_PHONE_NUMBER_ID, message: { id: 'w' + ++n, from, timestamp: Math.floor(clock / 1000), type: 'text', text: { body }, kapso: { direction: 'inbound' } } }); await bot.idle(); };
  await say('human');
  await say('how much is the tee?');
  await bot.sendTo(from, 'Hi, Kofi here. Yes, GHS 55 and we deliver tomorrow.');
  clock += 11 * 60000;
  const [chat] = bot.studyQueue(1);
  assert.deepEqual(chat.turns.map(t => t.who), ['CUSTOMER', 'BOT', 'CUSTOMER', 'BOT', 'SHOP']);
  await bot.close();
});
