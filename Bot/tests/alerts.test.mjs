import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { openKapso } from '../kapso.mjs';
import { chatSignal, plainSignal } from '../signals.mjs';
import { alertKeyboard } from '../telegram-panel.mjs';
import { assist } from '../assistant.mjs';
import { customerReply } from '../whatsapp.mjs';

const env = { KAPSO_API_KEY: 'k', KAPSO_PHONE_NUMBER_ID: '123', KAPSO_WEBHOOK_SECRET: 's'.repeat(40), KAPSO_STATE_FILE: ':memory:' };
const config = { storeUrl: 'https://example.org', storeSecret: 'x'.repeat(40), botSecret: 'b'.repeat(40) };
const ama = '233240000000';

function setup(options = {}) {
  const alerts = [], sent = [], asked = [];
  let settings = { whatsapp: 'off' };
  const brain = { settings: () => settings, customer: async () => ({}), chatSave: () => {}, chatsSince: async () => [], chatsPrune: async () => {}, inboxOpen: async () => null, inboxTouch: async () => {}, business: () => ({}), touch: () => {}, learnFrom: async () => {}, flush: async () => {} };
  const bot = openKapso(config, env, { brain, debounceMs: 0, staffWaitMs: 0, alertWaitMs: 40, markRead: async () => {}, reminders: false, readMedia: null, answer: async ({ text }) => 'Reply to ' + text,
    classify: async a => { asked.push(a); return plainSignal(a.said); }, notify: async a => alerts.push(a), send: async (_, to, m) => { sent.push(m); return 'o' + sent.length; }, ...options });
  let n = 0;
  const post = (kind, message) => {
    const raw = Buffer.from(JSON.stringify({ phone_number_id: '123', conversation: { contact_name: 'Ama', phone_number: ama }, message: { id: 'm' + ++n, timestamp: Math.floor(Date.now() / 1000), ...message } }));
    assert.equal(bot.accept(raw, { 'x-webhook-event': 'whatsapp.message.' + kind, 'x-webhook-signature': createHmac('sha256', env.KAPSO_WEBHOOK_SECRET).update(raw).digest('hex') }), 200);
  };
  const say = async (body, more = {}) => { post('received', { from: ama, type: 'text', text: { body }, kapso: { direction: 'inbound' }, ...more }); await bot.idle(); };
  const staff = async body => { await new Promise(r => setTimeout(r, 5)); post('sent', { to: ama, type: 'text', text: { body }, timestamp: Math.floor(Date.now() / 1000) + 20, kapso: { direction: 'outbound', origin: 'business_app' } }); await bot.idle(); };
  const later = async () => { await new Promise(r => setTimeout(r, 60)); await bot.checkUnattended(); };
  return { bot, alerts, sent, asked, say, staff, later, set: v => { settings = v; } };
}

test('small talk is never reported; someone buying is, once, with the choice to hand them to the bot', async () => {
  const t = setup();
  await t.say('good morning');
  await t.later();
  assert.equal(t.alerts.length, 0);
  await t.say('how much is the black tee?');
  await t.bot.checkUnattended();
  assert.equal(t.alerts.length, 0, 'the team gets a moment to answer first');
  await t.later();
  assert.deepEqual(t.alerts.map(a => a.kind), ['buying']);
  assert.match(t.alerts[0].text, /WANTS TO BUY[^]*Ama[^]*black tee/);
  await t.say('do you have size L');
  await t.later();
  assert.equal(t.alerts.length, 1, 'the same thing is not reported twice');
  await t.say('I have paid but no answer, this is a scam');
  await t.later();
  assert.deepEqual(t.alerts.map(a => a.kind), ['buying', 'urgent']);
  assert.equal(t.sent.length, 0, 'the bot is off: nothing goes to the customer');
  const data = alertKeyboard('buying', ama).flat().map(b => b.callback_data);
  assert.deepEqual(data, ['p:oa:' + ama, 'p:rp:' + ama, 'p:c:' + ama]);
  await t.bot.close();
});

test('someone on the team is already attending to them: no alert, and no AI call', async () => {
  const t = setup();
  await t.say('how much is the hoodie');
  await t.staff('250');
  await t.later();
  assert.equal(t.alerts.length, 0);
  // They are chatting: the next message waits for the team too, even one about buying.
  await t.say('ok I want 2');
  await t.later();
  assert.equal(t.alerts.length, 0);
  assert.equal(t.asked.length, 0);
  await t.bot.close();
});

test('the person was given to the bot, or the bot was turned on, before the check: no alert', async () => {
  const t = setup();
  await t.say('how much is the hoodie');
  t.set({ whatsapp: 'off', only: ama });
  t.bot.takeOver(ama);
  await t.bot.idle();
  await t.later();
  assert.equal(t.alerts.length, 0);
  assert.equal(t.sent.length, 1);
  await t.bot.close();
});

test('a voice note is listened to before deciding', async () => {
  const t = setup({ readMedia: async () => ({ ok: true, kind: 'voice', text: 'please I want to buy three black shirts' }) });
  await t.say('', { type: 'audio', text: undefined, audio: { id: 'a1' } });
  await t.later();
  assert.deepEqual(t.alerts.map(a => a.kind), ['buying']);
  assert.match(t.alerts[0].text, /three black shirts/);
  await t.bot.close();
});

test('the AI reads the chat; when it is down, the plain check decides', async () => {
  const reply = text => async () => JSON.stringify({ action: 'reply', reply: text });
  assert.deepEqual(await chatSignal({ said: 'yes', history: [{ role: 'assistant', content: 'Should I send the payment details?' }], generate: reply('BUYING: wants the payment details') }), { kind: 'buying', note: 'wants the payment details' });
  assert.equal((await chatSignal({ said: 'do you have my charger', generate: reply('NONE: personal chat') })).kind, 'none');
  const down = async () => { throw new Error('down'); };
  assert.equal((await chatSignal({ said: 'how much is the tee', generate: down })).kind, 'buying');
  assert.equal((await chatSignal({ said: 'happy birthday bro', generate: down })).kind, 'none');
  // Trouble never waits for the AI's opinion.
  assert.equal((await chatSignal({ said: 'my order came torn', generate: reply('NONE') })).kind, 'urgent');
});

test('thinking about it gets a few words; the AI being down never turns into a product list nobody asked for', async () => {
  for (const text of ['ok let me think about it', 'I’ll get back to you', 'hmm i will think']) {
    const r = await customerReply({ session: {}, text, from: ama, config, assistant: async () => assert.fail(text) });
    assert.ok(r.length < 30, r);
  }
  const products = [{ slug: 'ls', name: 'LONG SLEEVE 240GSM', price: 75, stock: [['BLACK', 'L', 5]] }];
  const ask = message => assist({ message, history: [{ role: 'user', content: 'long sleeve' }], customer: true, config: { ...config, storeUrl: 'https://alerts-test.example' }, generate: async () => { throw Object.assign(new Error('down'), { code: 'AI_UNAVAILABLE' }); },
    request: async () => ({}), search: async () => ({ products, total: 1 }) });
  for (const text of ['hmm that is expensive', 'how long does delivery to Kumasi take']) assert.equal((await ask(text)).waitTeam, true, text);
});
