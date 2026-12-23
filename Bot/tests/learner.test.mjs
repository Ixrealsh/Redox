import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { openBrain } from '../brain.mjs';
import { openKapso } from '../kapso.mjs';
import { startLearner, usableItems, insightNotes, LEARN_PROMPT } from '../learner.mjs';

const from = '233240000000';
const config = { botSecret: 'k'.repeat(32), storeUrl: 'https://example.org' };
const env = { KAPSO_PHONE_NUMBER_ID: '111111', KAPSO_STATE_FILE: ':memory:', KAPSO_API_KEY: 'test', KAPSO_WEBHOOK_SECRET: 's'.repeat(32) };
const MIN = 60000;

test('only safe, general answers are kept from a chat', () => {
  const items = usableItems({ items: [
    { question: 'Do you print custom logos on tees?', answer: 'Yes, we print any logo. Send the design and we confirm the price.' },
    { question: 'Where is RD-120?', answer: 'Your order RD-120 is on the way.' },
    { question: 'What is your number?', answer: 'Call Kofi on 0207777777 anytime.' },
    { question: 'Hi', answer: 'Hello' },
  ] }, { momoNumber: '0551234567' });
  assert.deepEqual(items.map(i => i.question), ['Do you print custom logos on tees?']);
  assert.equal(usableItems({ items: [{ question: 'How do I pay by MoMo?', answer: 'Send it to 0551234567 and share the screenshot.' }] }, { momoNumber: '0551234567' }).length, 1, 'the official number is fine');
  assert.deepEqual(usableItems(null), []);
  assert.match(LEARN_PROMPT, /SHOP/);
});

test('the website order data becomes notes the bot can recommend from', () => {
  const notes = insightNotes({ orders: 40, days: 90, bestSellers: [{ name: '230gsm Plain Tee', count: 54 }], topSizes: [{ name: 'L', count: 30 }], topColours: [{ name: 'Black', count: 41 }], pickupShare: 0.25, averageOrder: 142.6, averageItems: 2 });
  assert.deepEqual(notes.map(n => n.topic), ['Best sellers', 'Popular sizes', 'Popular colours', 'Pickup or delivery', 'Typical order']);
  assert.match(notes[0].content, /230gsm Plain Tee \(54 sold\)/);
  assert.match(notes[3].content, /25%/);
  assert.deepEqual(insightNotes({ orders: 0 }), []);
});

test('the bot learns from finished chats bit by bit, only from the team, and waits for approval', async () => {
  let clock = Date.now();
  const brain = await openBrain({ BRAIN_STATE_FILE: ':memory:' }, { flushMs: -1, now: () => clock });
  const bot = openKapso(config, env, { brain, now: () => clock, debounceMs: 0, staffWaitMs: 0, markRead: async () => {}, reminders: false,
    answer: async ({ text }) => (/human/.test(text) ? (() => { throw new Error('unused'); })() : 'Bot answer about ' + text),
    send: async () => 'wamid.' + Math.random() });
  const sign = raw => createHmac('sha256', env.KAPSO_WEBHOOK_SECRET).update(raw).digest('hex');
  let n = 0;
  const say = async (body, phone = from) => {
    const raw = Buffer.from(JSON.stringify({ phone_number_id: '111111', message: { id: 'w' + ++n, from: phone, timestamp: Math.floor(clock / 1000), type: 'text', text: { body }, kapso: { direction: 'inbound' } } }));
    bot.accept(raw, { 'x-webhook-event': 'whatsapp.message.received', 'x-webhook-signature': sign(raw) });
    await bot.idle();
  };
  // Chat 1: the team answers a printing question. Chat 2: only the bot talks.
  await say('can you print my logo on 20 tees?');
  await bot.sendTo(from, 'Yes! Send the logo and we print within 3 days.');
  await say('do you have black caps?', '233250000000');

  const transcripts = [];
  const generate = async ({ message, format }) => {
    assert.equal(format, 'json');
    transcripts.push(message);
    return JSON.stringify({ items: [{ question: 'Can you print my logo on tees?', answer: 'Yes. Send the logo and we print within 3 days.' }] });
  };
  const request = async () => ({ insights: { orders: 3, bestSellers: [{ name: 'Plain Tee', count: 5 }] } });
  const learner = startLearner({ brain, whatsapp: bot, config, request, generate, now: () => clock, timers: false });

  // Right after a message: customers first, no learning at all.
  assert.deepEqual(await learner.tick(), { skipped: 'customers are chatting' });
  // A few quiet minutes, but the chats may still be going on: not studied yet.
  clock += 3 * MIN;
  let step = await learner.tick();
  assert.equal(step.studied, 0);
  clock += 8 * MIN;
  step = await learner.tick();
  assert.equal(step.studied, 2, 'a small batch: both settled chats');
  assert.equal(step.saved, 1);
  assert.equal(transcripts.length, 1, 'a chat with no team answer costs no AI call');
  assert.match(transcripts[0], /CUSTOMER: can you print my logo/);
  assert.match(transcripts[0], /SHOP: Yes! Send the logo/);
  assert.match(transcripts[0], /BOT: Bot answer/);
  const suggested = brain.knowledge().find(k => k.source === 'suggested');
  assert.equal(suggested.topic, 'Can you print my logo on tees?');
  assert.deepEqual(brain.relevant('can you print my logo'), [], 'not used before the team approves it');
  assert.ok(brain.knowledge().some(k => k.source === 'insight' && /Plain Tee \(5 sold\)/.test(k.content)), 'website data learned');

  // Nothing new: the bookmark means nothing is read twice.
  clock += 11 * MIN;
  step = await learner.tick();
  assert.equal(step.studied, 0);
  // New turns in chat 1: only those are studied, and a repeat strengthens the suggestion.
  await say('and hoodies too?');
  await bot.sendTo(from, 'Yes, hoodies too, same 3 days.');
  clock += 11 * MIN;
  step = await learner.tick();
  assert.equal(step.studied, 1);
  assert.equal(step.repeated, 1);
  assert.doesNotMatch(transcripts.at(-1), /can you print my logo/, 'starts after the bookmark');
  assert.equal(brain.knowledge().find(k => k.id === suggested.id).uses, 1);

  // The team approves: from now on it answers directly.
  await brain.approve(suggested.id);
  assert.ok(brain.relevant('can you print my logo on tees').length);
  assert.match(brain.directAnswer('Can you print my logo on tees?'), /within 3 days/);

  // Never while customers are chatting, and never when switched off.
  await say('hello again');
  assert.deepEqual(await learner.tick(), { skipped: 'customers are chatting' });
  await brain.setSetting('autolearn', 'off');
  clock += 11 * MIN;
  const before = transcripts.length;
  await learner.tick({ force: true });
  assert.equal(transcripts.length, before);
  const status = await brain.learnerStatus();
  assert.equal(status.chatsStudied, 3);
  assert.equal(status.learned, 1);
  await bot.close();
  await brain.close();
});
