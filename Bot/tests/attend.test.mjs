import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { openBrain } from '../brain.mjs';
import { openKapso } from '../kapso.mjs';
import { assist } from '../assistant.mjs';
import { createTelegramHandler } from '../telegram.mjs';
import { attendance, attendAgain, attendEveryone, attendNobody, attendOnly, quietFor, setBrief, stopAttending, untag } from '../attend.mjs';
import { BOT_ANSWER, customerReply } from '../whatsapp.mjs';
import { chatText, humanize, typingTime } from '../voice.mjs';

const env = { KAPSO_PHONE_NUMBER_ID: '123456789', KAPSO_STATE_FILE: ':memory:', KAPSO_API_KEY: 'test', KAPSO_WEBHOOK_SECRET: 's'.repeat(32) };
const config = { botSecret: 'k'.repeat(32), storeSecret: 's'.repeat(32), storeUrl: 'https://example.org' };
const ama = '233240000000', kofi = '233200000000', esi = '233270000000';
const newBrain = () => openBrain({ BRAIN_STATE_FILE: ':memory:' }, { flushMs: -1 });

async function setup({ answer = async ({ text }) => 'Reply to ' + text, writer, ...options } = {}) {
  const brain = await newBrain();
  const sent = [], alerts = [], tg = [];
  const now = Date.now();
  const bot = openKapso(config, env, { brain, debounceMs: 0, staffWaitMs: 0, markRead: async () => {}, reminders: false, readMedia: null, answer,
    notify: async a => alerts.push(a), send: async (_, to, msg) => { sent.push({ to, text: typeof msg === 'string' ? msg : msg.text, buttons: msg.buttons }); return 'out-' + sent.length; }, ...options });
  let n = 0;
  const accept = (body, type) => {
    const raw = Buffer.from(JSON.stringify(body));
    bot.accept(raw, { 'x-webhook-event': 'whatsapp.message.' + type, 'x-webhook-signature': createHmac('sha256', env.KAPSO_WEBHOOK_SECRET).update(raw).digest('hex') });
  };
  const post = (from, body) => accept({ phone_number_id: env.KAPSO_PHONE_NUMBER_ID, conversation: { contact_name: { [ama]: 'Ama', [kofi]: 'Kofi' }[from] },
    message: { id: 'm' + ++n, from, timestamp: Math.floor(now / 1000) + n, type: 'text', text: { body }, kapso: { direction: 'inbound' } } }, 'received');
  const say = async (from, body) => { post(from, body); await bot.idle(); };
  const state = { users: {} };
  let id = 100;
  const api = async (method, body) => { const r = { message_id: method === 'editMessageText' ? body.message_id : ++id }; tg.push({ method, body }); return r; };
  const handle = createTelegramHandler({ state, save: async () => {}, api, config, adminIds: ['7'], whatsapp: bot, brain, writer, assistant: async () => ({ reply: 'assistant' }) });
  let u = 0;
  const type = (text, reply) => handle({ message: { message_id: ++u, text, from: { id: 7 }, chat: { id: 7, type: 'private' }, ...(reply ? { reply_to_message: reply } : {}) } });
  const tap = data => handle({ callback_query: { id: 'q', data, from: { id: 7 }, message: { message_id: 555, chat: { id: 7, type: 'private' } } } });
  const last = () => tg.filter(s => ['sendMessage', 'editMessageText'].includes(s.method)).at(-1).body;
  const buttons = () => (last().reply_markup?.inline_keyboard || []).flat().map(b => b.callback_data).filter(Boolean);
  return { brain, bot, sent, alerts, post, say, type, tap, last, buttons, close: async () => { await bot.close(); await brain.close(); } };
}

test('who the bot attends to: everyone, only the tagged, nobody, and never the stopped', async () => {
  const brain = await newBrain();
  assert.equal(attendance(brain.settings()).mode, 'on');
  await attendNobody(brain);
  assert.equal(quietFor(ama, brain.settings()), 'off');
  await attendOnly(brain, ama);
  assert.deepEqual([ama, kofi].map(p => quietFor(p, brain.settings())), ['', 'off']);
  await attendOnly(brain, kofi, { add: true });
  assert.deepEqual(attendance(brain.settings()).only, [ama, kofi]);
  await attendOnly(brain, esi);
  assert.deepEqual(attendance(brain.settings()).only, [esi], 'only means only');
  await untag(brain, esi);
  assert.equal(attendance(brain.settings()).mode, 'off');
  await stopAttending(brain, ama);
  await attendEveryone(brain);
  assert.deepEqual([ama, kofi].map(p => quietFor(p, brain.settings())), ['stopped', ''], 'a stop outlives turning the bot on');
  await attendAgain(brain, ama);
  assert.equal(quietFor(ama, brain.settings()), '');
  await assert.rejects(brain.setSetting('nope', 'x'));
  await assert.rejects(attendNobody(undefined), /database/);
  // More people than an ordinary setting could hold.
  const many = Array.from({ length: 200 }, (_, i) => String(233240000000 + i));
  await brain.setSetting('stopped', many.join(','));
  assert.equal(attendance(brain.settings()).stopped.length, 200);
  await brain.close();
});

test('paused completely: silent for chats the team was handed, for "resume" from a customer, and for an answer already on its way', async () => {
  let release;
  const t = await setup({ answer: async ({ session, text }) => {
    if (text === 'slow') await new Promise(r => { release = r; });
    if (text === 'help') Object.assign(session, { paused: true, pauseReason: 'human', handedOff: 'human' });
    return 'Reply to ' + text;
  } });
  await t.say(ama, 'help');
  assert.equal(t.sent.length, 1);
  t.post(kofi, 'slow');
  while (!release) await new Promise(r => setTimeout(r, 5));
  await t.tap('p:off');
  assert.match(t.last().text, /The bot is OFF 🔴/);
  release();
  await t.bot.idle();
  await t.say(ama, 'still there?');
  await t.say(ama, 'resume');
  await t.say(esi, 'hi');
  assert.equal(t.sent.length, 1, 'nothing goes out once it is off');
  assert.equal(t.bot.info(kofi).state, 'off');
  assert.equal(t.bot.info(kofi).waiting, 1, 'what they wrote is kept');
  // On again: autonomous for everyone.
  await t.tap('p:on');
  assert.match(t.last().text, /ON 🟢/);
  await t.say(esi, 'hello');
  assert.equal(t.sent.at(-1).text, 'Reply to hello');
  await t.close();
});

test('the database being unreachable never switches an off bot on', async () => {
  const t = await setup({ brain: undefined, fallbackSettings: { whatsapp: 'off' } });
  await t.say(ama, 'hi');
  assert.equal(t.sent.length, 0);
  await t.close();
});

test('tag a number in Telegram: only that person is attended, starting with what they already asked', async () => {
  const t = await setup();
  await t.tap('p:off');
  await t.say(ama, 'do you have black in L?');
  await t.say(kofi, 'price?');
  await t.type('🤖 Bot control');
  assert.ok(t.buttons().includes('p:only'));
  await t.tap('p:only');
  await t.type('024 000 0000');
  await t.bot.idle();
  assert.deepEqual(t.sent.map(s => [s.to, s.text]), [[ama, 'Reply to do you have black in L?']]);
  await t.say(kofi, 'hello?');
  await t.say(ama, 'and white?');
  assert.deepEqual(t.sent.map(s => s.to), [ama, ama]);
  // A second person: switch or add, never silently.
  await t.tap('p:o:' + kofi);
  assert.deepEqual(t.buttons().slice(0, 2), ['p:o1:' + kofi, 'p:oa:' + kofi]);
  await t.tap('p:o1:' + kofi);
  await t.bot.idle();
  assert.equal(t.sent.at(-1).to, kofi);
  const count = t.sent.length;
  await t.say(ama, 'you there?');
  assert.equal(t.sent.length, count);
  // Someone who has never written can be tagged too; the bot starts when they write.
  await t.tap('p:only');
  await t.type('0270000000');
  await t.tap('p:oa:' + esi);
  await t.say(esi, 'hi');
  assert.equal(t.sent.at(-1).to, esi);
  await t.close();
});

test('while on for everyone, "only this person" asks first; stopping someone lasts until they are attended again', async () => {
  const t = await setup();
  await t.say(ama, 'one');
  await t.tap('p:o:' + ama);
  assert.match(t.last().text, /stops answering everyone else/);
  assert.equal(attendance(t.brain.settings()).mode, 'on');
  await t.tap('p:h:' + ama);
  assert.match(t.last().text, /⛔ The bot stopped attending/);
  await t.say(ama, 'two');
  await t.say(kofi, 'three');
  assert.deepEqual(t.sent.map(s => s.text), ['Reply to one', 'Reply to three']);
  // The website handing the chat back does not lift a stop.
  t.bot.resume(ama);
  await t.say(ama, 'four');
  assert.equal(t.sent.length, 2);
  await t.tap('p:bc');
  assert.ok(t.buttons().includes('p:ag:' + ama));
  await t.tap('p:t:' + ama);
  await t.bot.idle();
  assert.match(t.sent.at(-1).text, /two[^]*four/);
  assert.deepEqual(attendance(t.brain.settings()), { mode: 'on', only: [], stopped: [] });
  await t.close();
});

test('instructions for one person reach the AI for that person only, and skip the standard lines', async () => {
  const seen = [];
  const t = await setup({ answer: args => customerReply({ ...args, assistant: async a => { seen.push(a.memory?.profile?.brief || ''); return { reply: 'Hey Ama, still want the 20 tees?' }; } }) });
  await t.tap('p:in:' + ama);
  await t.type('Wholesale buyer. GHS 45 each from 20 pieces.');
  assert.match(t.last().text, /📌 Saved/);
  await t.say(ama, 'hi');
  assert.equal(t.sent.at(-1).text, 'Hey Ama, still want the 20 tees?');
  await t.say(kofi, 'hi');
  assert.match(t.sent.at(-1).text, /^Hey, what do u want/);
  assert.equal(t.sent.at(-1).buttons, undefined, 'no menu buttons');
  assert.deepEqual(seen, ['Wholesale buyer. GHS 45 each from 20 pieces.']);
  await t.type(ama);
  assert.match(t.last().text, /📌 Your instructions: Wholesale buyer/);
  await t.tap('p:inx:' + ama);
  await t.say(ama, 'hi');
  assert.equal(seen.length, 1);
  await t.close();
  let context;
  await assist({ customer: true, message: 'hi', config, search: async () => ({ products: [], total: 0 }), memory: { profile: { brief: 'Be extra patient' } },
    generate: async ({ storeContext }) => { context = storeContext; return '{"action":"reply","reply":"Hey"}'; } });
  assert.equal(context.ownerInstructions, 'Be extra patient');
});

test('the bot asks the owner, and passes the answer on in its own words', async () => {
  const wrote = [];
  const t = await setup({
    answer: args => customerReply({ ...args, assistant: a => assist({ ...a, search: async () => ({ products: [], total: 0 }),
      generate: async () => '{"action":"ask_owner","reason":"Bulk price","question":"They want 20 tees at GHS 40 each. Okay?"}' }) }),
    writer: async args => { wrote.push(args); return 'We can do 45 each for the 20, is that okay?'; } });
  await t.say(ama, 'can you do 20 at 40 each');
  assert.match(t.sent[0].text, /check|confirm|find out/);
  const alert = t.alerts.at(-1);
  assert.equal(alert.kind, 'ask');
  assert.match(alert.text, /They want 20 tees at GHS 40 each\. Okay\?/);
  assert.equal(t.bot.info(ama).state, 'asking');
  await t.type('no, 45 is the last', { message_id: 9000, text: alert.text });
  assert.match(wrote[0].instruction, /20 tees at GHS 40 each[^]*no, 45 is the last/);
  assert.equal(t.sent.at(-1).text, 'We can do 45 each for the 20, is that okay?');
  const info = t.bot.info(ama);
  assert.equal(info.state, 'bot');
  assert.equal(info.waiting, 0);
  assert.equal(info.history.at(-1).bot, true);
  assert.equal((await t.brain.inbox('open')).length, 0, 'the inbox item is closed');
  await t.close();
});

test('an answer the bot words with a number nobody gave it waits for the owner', async () => {
  const t = await setup({ answer: args => customerReply({ ...args, assistant: async () => ({ handoff: { reason: 'x', question: 'Who do they call?' } }) }), writer: async () => 'Call us on 0559999999' });
  await t.say(ama, 'who do I call');
  await t.tap('p:an:' + ama);
  await t.type('tell him to call the shop');
  assert.equal(t.sent.length, 1);
  assert.match(t.last().text, /tell him to call the shop[^]*as you typed it/);
  await t.close();
});

test('it texts like a person, and never pretends to be one', async () => {
  const ask = text => customerReply({ session: {}, text, from: ama, config, assistant: async () => assert.fail('no AI needed') });
  for (const q of ['are you a bot?', 'Are you a real person', 'r u human', 'am I talking to a robot', 'is this ai?']) assert.equal(await ask(q), BOT_ANSWER, q);
  assert.match(chatText(BOT_ANSWER), /automated assistant/);
  assert.match(humanize('Yes, I’m an AI, but the team is here.'), /I’m an AI/);
  assert.equal(chatText('The *Heavy Hoodie* is *GHS 250*'), 'The Heavy Hoodie is GHS 250');
  assert.match(chatText('Ama Mensah\nPlain Tee Black L ×1\nTotal: GHS 70'), /\*Total: GHS 70\*/);
  assert.deepEqual([typingTime(5, 40), typingTime(100, 40), typingTime(2000, 40), typingTime(100, 0)], [2000, 5200, 9000, 0]);
});

test('the chats as a tick list: a tap gives the bot access to that person, another tap takes it back', async () => {
  const t = await setup();
  await t.tap('p:off');
  await t.say(ama, 'do you have black in L?');
  await t.say(kofi, 'price?');
  assert.equal(t.sent.length, 0);
  await t.tap('p:only');
  const labels = () => t.last().reply_markup.inline_keyboard.flat().map(b => b.text);
  assert.ok(labels().some(l => l.startsWith('⬜ Ama')) && labels().some(l => l.startsWith('⬜ Kofi')));
  await t.tap(`p:pt:${ama}:0`);
  await t.bot.idle();
  assert.deepEqual(t.sent.map(s => [s.to, s.text]), [[ama, 'Reply to do you have black in L?']], 'what they asked is answered');
  assert.match(t.last().text, /attends to Ama/);
  assert.ok(labels().some(l => l.startsWith('✅ Ama')) && labels().some(l => l.startsWith('⬜ Kofi')));
  await t.say(kofi, 'hello?');
  assert.equal(t.sent.length, 1, 'nobody else gets anything');
  // Someone not on the list: their number, typed under the list. Both quick taps count.
  await t.tap('p:only');
  await t.type('0270000000');
  await Promise.all([t.tap(`p:pt:${ama}:0`), t.tap(`p:pt:${kofi}:0`)]);
  await t.bot.idle();
  assert.deepEqual(attendance(t.brain.settings()), { mode: 'only', only: [esi, kofi], stopped: [] });
  // Tagged without a chat yet: still listed, so it can be unticked.
  await t.tap('p:only');
  assert.ok(t.buttons().includes(`p:pt:${esi}:0`));
  await t.tap(`p:pt:${esi}:0`);
  await t.tap(`p:pt:${kofi}:0`);
  assert.equal(attendance(t.brain.settings()).mode, 'off', 'nobody ticked is off, never on for everyone');
  // On for everyone: narrowing it to one person asks first.
  await t.tap('p:on');
  await t.tap(`p:pt:${ama}:0`);
  assert.match(t.last().text, /Attend ONLY to Ama/);
  assert.equal(attendance(t.brain.settings()).mode, 'on');
  await t.close();
});

test('a long list of chats comes in pages', async () => {
  const t = await setup();
  await t.tap('p:off');
  for (let i = 0; i < 10; i++) await t.say(String(233240000100 + i), 'hi');
  await t.tap('p:only');
  assert.equal(t.buttons().filter(b => b.startsWith('p:pt:')).length, 8);
  assert.ok(t.buttons().includes('p:only:1'));
  await t.tap('p:only:1');
  assert.equal(t.buttons().filter(b => b.startsWith('p:pt:')).length, 2);
  assert.ok(t.buttons().includes('p:only:0'));
  await t.close();
});

test('a greeting gets a short plain one back', async () => {
  const say = async text => chatText((await customerReply({ session: {}, text, from: ama, config, settings: {}, assistant: async () => ({ reply: 'AI' }) })).text ?? 'AI');
  for (const text of ['Goodafternoon', 'good afternoon', 'Good Afternoon sir', 'gud afternoon', 'hello, good afternoon', 'afternoon!']) assert.equal(await say(text), 'Afternoon, what do u want? U want a tee?', text);
  assert.equal(await say('gm'), 'Morning, what do u want? U want a tee?');
  assert.equal(await say('Goodevening boss'), 'Evening, what do u want? U want a tee?');
  assert.equal(await say('hi'), 'Hey, what do u want? U want a tee?');
  for (const text of ['good', 'afternoon delivery possible?', 'hi do you have hoodies', 'g' + 'o'.repeat(5000)]) assert.equal(await say(text), 'AI', text.slice(0, 40));
});
