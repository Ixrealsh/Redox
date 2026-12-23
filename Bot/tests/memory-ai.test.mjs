import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { configuredModels, generateReply, splitContext } from '../ai-provider.mjs';
import { assist, generalBrowse, noHoldOffer, unansweredBefore } from '../assistant.mjs';
import { openBrain } from '../brain.mjs';
import { openKapso, rebuildHistory } from '../kapso.mjs';

const MF = { AI_PROVIDER: 'modelflare', MODELFLARE_API_KEY: 'mf', GEMINI_API_KEY: 'g', AI_MODEL: 'gemini-x', ANTHROPIC_API_KEY: 'a', MODELFLARE_CLAUDE_MODEL: 'claude-x' };
const ok = content => ({ ok: true, status: 200, headers: new Headers(), json: async () => ({ choices: [{ finish_reason: 'stop', message: { content } }] }) });

test('AI_PROVIDER=modelflare uses ModelFlare alone, never another AI', () => {
  assert.deepEqual(configuredModels(MF), [{ label: 'ModelFlare', model: 'deepseek-v4.1-flash' }]);
  assert.deepEqual(configuredModels({ ...MF, MODELFLARE_API_KEY: '' }), []);
});

test('the second ModelFlare key backs up a slow first one with a fast Gemini model, still only ModelFlare', async () => {
  const BK = { ...MF, MODELFLARE_MEDIA_KEY: 'mk', AI_HEDGE_MS: '50' };
  assert.deepEqual(configuredModels(BK), [{ label: 'ModelFlare', model: 'deepseek-v4.1-flash' }, { label: 'ModelFlare backup', model: 'gemini-3.5-flash-lite' }]);
  assert.equal(configuredModels({ ...BK, MODELFLARE_BACKUP_MODEL: 'off' }).length, 1);
  const seen = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    seen.push([url, init.headers.authorization, body.model]);
    // DeepSeek hangs; the backup answers.
    if (body.model === 'deepseek-v4.1-flash') return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
    return ok('{"action":"reply","reply":"Yes, we have it."}');
  };
  const began = Date.now();
  const reply = await generateReply({ env: BK, fetchImpl, message: 'Any tees?', systemPrompt: 'RULES\n', deadline: Date.now() + 20000 });
  assert.equal(JSON.parse(reply).reply, 'Yes, we have it.');
  assert.ok(Date.now() - began < 3000);
  assert.ok(seen.every(([url]) => url === 'https://modelflare.dev/v1/chat/completions'));
  assert.deepEqual(seen.find(([, , model]) => model === 'gemini-3.5-flash-lite').slice(1), ['Bearer mk', 'gemini-3.5-flash-lite']);
});

test('ModelFlare: minimal thinking, steady facts in the system prompt, live data with the message, retried when slow or busy', async () => {
  const calls = [];
  let n = 0;
  const fetchImpl = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    n++;
    if (n === 1) throw Object.assign(new Error('slow'), { name: 'TimeoutError' });
    if (n === 2) return { ok: false, status: 429, headers: new Headers({ 'retry-after': '0' }), json: async () => ({}) };
    return ok('{"action":"reply","reply":"We have tees."}');
  };
  const reply = await generateReply({ env: MF, fetchImpl, message: 'Any tees?', history: [{ role: 'user', content: 'hi', staff: true }, { role: 'assistant', content: 'Hello!' }],
    systemPrompt: 'RULES\n', storeContext: { policies: 'Returns in 7 days', relevantProducts: [{ name: 'Tee' }] }, deadline: Date.now() + 30000 });
  assert.equal(JSON.parse(reply).reply, 'We have tees.');
  assert.equal(calls.length, 3);
  assert.ok(calls.every(c => c.url === 'https://modelflare.dev/v1/chat/completions'));
  const body = calls[2].body;
  assert.equal(body.reasoning_effort, 'minimal');
  assert.ok(body.max_completion_tokens >= 1000);
  assert.equal(body.messages[0].role, 'system');
  assert.match(body.messages[0].content, /^RULES\n\{"policies":"Returns in 7 days"\}$/);
  // Only role and text reach the provider.
  assert.deepEqual(body.messages[1], { role: 'user', content: 'hi' });
  assert.match(body.messages.at(-1).content, /^LIVE DATA for this message: \{"relevantProducts":\[\{"name":"Tee"\}\]\}\n\nMESSAGE: Any tees\?/);
  // MODELFLARE_REASONING=off leaves the provider's default.
  const plain = [];
  await generateReply({ env: { ...MF, MODELFLARE_REASONING: 'off' }, fetchImpl: async (_, init) => { plain.push(JSON.parse(init.body)); return ok('Hi'); }, message: 'x' });
  assert.equal(plain[0].reasoning_effort, undefined);
});

test('no AI call starts once the customer has waited long enough', async () => {
  let called = 0;
  await assert.rejects(generateReply({ env: MF, fetchImpl: async () => { called++; return ok('Hi'); }, message: 'x', deadline: Date.now() + 1000 }), /too long/);
  assert.equal(called, 0);
});

test('splitContext keeps steady facts apart from live data', () => {
  assert.deepEqual(splitContext({ policies: 'p', shopFacts: { a: 1 }, relevantProducts: [], draft: undefined, results: [] }),
    { stable: { policies: 'p', shopFacts: { a: 1 } }, live: { relevantProducts: [], results: [] } });
});

const products = [
  { slug: 'tee', name: 'Plain Tee', price: 55, variants: [{ color: 'Black', size: 'M', quantity: 4, available: true }] },
  { slug: 'hoodie', name: 'Heavy Hoodie', price: 250, variants: [{ color: 'Grey', size: 'XL', quantity: 3, available: true }] },
];
const search = async () => ({ total: 2, products });
const config = { storeUrl: 'https://example.org', storeSecret: 's'.repeat(32), botSecret: 'k'.repeat(32) };

test('"See what\'s in stock" is answered from the live shelf with no AI call', async () => {
  const noAI = async () => { throw new Error('AI must not be called'); };
  for (const message of ['What do you have in stock?', 'what do u have', 'See what’s in stock']) {
    const r = await assist({ customer: true, message, history: [], config, search, generate: noAI });
    assert.match(r.reply, /Plain Tee/, message);
    assert.match(r.reply, /Heavy Hoodie/, message);
  }
  assert.equal(generalBrowse('do you have black hoodies in XL?', products.map(p => ({ ...p, stock: [['Black', 'XL', 1]] }))), false);
});

test('the bot never offers to hold stock, and a deferral reaches the team with the real question', async () => {
  assert.equal(noHoldOffer('It is *GHS 75*. Want me to hold one for you?'), 'It is *GHS 75*. Want to order one?');
  assert.equal(noHoldOffer('Want me to hold any of these for you, or add you to the list?'), 'Want to order one?');
  assert.equal(noHoldOffer('Black L is in.\n\nWant me to set one of those aside in your basket?'), 'Black L is in.\n\nWant to order one?');
  assert.equal(noHoldOffer('Do you want to keep the same size? Black or white?'), 'Do you want to keep the same size? Black or white?');
  const history = [{ role: 'user', content: 'How much is delivery to Kumasi?' }, { role: 'assistant', content: 'Sorry, try again', unanswered: true }];
  const r = await assist({ customer: true, message: 'hello?', history, config, search, generate: async () => '{"action":"reply","reply":"Let me confirm the cost and I\'ll get back to you."}' });
  assert.equal(r.handoff.question, 'How much is delivery to Kumasi?\nhello?');
});

test('a question left with a holding reply is picked up by the next answer', async () => {
  const history = [{ role: 'user', content: 'Do you deliver to Kumasi?' }, { role: 'assistant', content: 'Sorry, try again', unanswered: true }];
  assert.deepEqual(unansweredBefore(history), ['Do you deliver to Kumasi?']);
  assert.deepEqual(unansweredBefore([...history, { role: 'user', content: 'ok' }, { role: 'assistant', content: 'Yes' }]), []);
  let seen;
  await assist({ customer: true, message: 'hello?', history, config, search, generate: async ({ storeContext }) => { seen = storeContext; return '{"action":"reply","reply":"Yes, we deliver to Kumasi."}'; } });
  assert.deepEqual(seen.unansweredEarlier, ['Do you deliver to Kumasi?']);
});

test('the brain keeps every chat in the database: coalesced writes, restore and prune', async () => {
  let t = 1000;
  const brain = await openBrain({ BRAIN_STATE_FILE: ':memory:' }, { now: () => t, chatFlushMs: -1 });
  brain.chatSave('1:233', { history: [{ role: 'user', content: 'a' }] }, 1000);
  brain.chatSave('1:233', { history: [{ role: 'user', content: 'b' }] }, 2000);
  brain.chatSave('learned:1:233', { at: 1500 }, 1500);
  brain.chatSave('1:old', { history: [] }, 500);
  brain.chatSave('learned:1:old', { at: 600 }, 600);
  await brain.chatFlush();
  const rows = await brain.chatsSince(0);
  assert.deepEqual(rows.map(r => r.chat), ['1:233', 'learned:1:233', 'learned:1:old', '1:old']);
  assert.equal(rows[0].data.history[0].content, 'b');
  assert.equal(rows[0].updated, 2000);
  // A quiet chat goes with its bookmark; a live chat keeps its bookmark however old.
  await brain.chatsPrune(1800);
  assert.deepEqual((await brain.chatsSince(0)).map(r => r.chat), ['1:233', 'learned:1:233']);
  await brain.close();
});

const env = { KAPSO_PHONE_NUMBER_ID: '123456789', KAPSO_STATE_FILE: ':memory:', KAPSO_API_KEY: 'test', KAPSO_WEBHOOK_SECRET: 's'.repeat(32) };
const from = '233240000000';
const now = Date.now();
const event = (id, body) => ({ phone_number_id: env.KAPSO_PHONE_NUMBER_ID, message: { id, from, timestamp: Math.floor(now / 1000), type: 'text', text: { body }, kapso: { direction: 'inbound' } } });
function post(bot, body) {
  const raw = Buffer.from(JSON.stringify(body));
  return bot.accept(raw, { 'x-webhook-event': 'whatsapp.message.received', 'x-webhook-signature': createHmac('sha256', env.KAPSO_WEBHOOK_SECRET).update(raw).digest('hex') });
}
function setup(options) {
  const sent = [], seen = [];
  const bot = openKapso(config, env, { now: () => now, debounceMs: 0, markRead: async () => {}, reminders: false,
    send: async (_, to, msg) => { sent.push(typeof msg === 'string' ? msg : msg.text); return 'out-' + sent.length; },
    answer: async ({ session, text }) => { seen.push(structuredClone(session.history || [])); return 'Reply to ' + text; }, ...options });
  return { bot, sent, seen };
}

test('after a restart the chat comes back from the database and simply continues', async () => {
  const saved = [];
  const chat = env.KAPSO_PHONE_NUMBER_ID + ':' + from;
  const brain = {
    chatsSince: async () => [
      { chat, updated: now - 60000, data: { name: 'Ama', history: [{ role: 'user', content: 'Black tee in M?' }, { role: 'assistant', content: 'Yes, GHS 55.' }] } },
      { chat: 'learned:' + chat, updated: now - 60000, data: { at: now - 60000, turns: 2 } },
    ],
    chatsPrune: async () => {}, chatSave: (k, s) => saved.push([k, s]),
    settings: () => ({}), customer: async () => undefined,
  };
  const fetchHistory = async () => { throw new Error('not needed: the database had the chat'); };
  const t = setup({ brain, fetchHistory });
  post(t.bot, event('w1', 'I will take it'));
  await t.bot.idle();
  assert.deepEqual(t.seen[0].map(m => m.content), ['Black tee in M?', 'Yes, GHS 55.']);
  assert.equal(t.bot.chat(from).name, 'Ama');
  assert.deepEqual(t.bot.chat(from).history.map(m => m.content), ['Black tee in M?', 'Yes, GHS 55.', 'I will take it', 'Reply to I will take it']);
  // Every change goes back to the database.
  assert.equal(saved.at(-1)[0], chat);
  assert.equal(saved.at(-1)[1].history.length, 4);
  await t.bot.close();
});

test('a chat the bot has no record of is read back from WhatsApp once, staff replies included', async () => {
  let reads = 0;
  const ts = s => String(Math.floor(now / 1000) - s);
  // Kapso lists the newest first.
  const fetchHistory = async (pid, phone) => {
    reads++;
    assert.equal(pid, env.KAPSO_PHONE_NUMBER_ID);
    assert.equal(phone, from);
    return [
      { id: 'w2', type: 'text', text: { body: 'Still there?' }, timestamp: ts(0), kapso: { direction: 'inbound' } },
      { id: 'x3', type: 'text', text: { body: 'The rider left at 2' }, timestamp: ts(100), kapso: { direction: 'outbound', origin: 'business_app' } },
      { id: 'x2', type: 'reaction', timestamp: ts(150), kapso: { direction: 'inbound' } },
      { id: 'x1', type: 'image', image: {}, timestamp: ts(200), kapso: { direction: 'inbound' } },
      { id: 'x0', type: 'text', text: { body: 'Where is my order?' }, timestamp: ts(300), kapso: { direction: 'inbound' } },
      { id: 'old', type: 'text', text: { body: 'last month' }, timestamp: ts(40 * 86400), kapso: { direction: 'inbound' } },
    ];
  };
  const t = setup({ fetchHistory });
  post(t.bot, event('w2', 'Still there?'));
  await t.bot.idle();
  assert.deepEqual(t.seen[0], [
    { role: 'user', content: 'Where is my order?' },
    { role: 'user', content: '[sent a photo]' },
    { role: 'assistant', content: 'The rider left at 2', staff: true },
  ]);
  post(t.bot, event('w3', 'ok thanks'));
  await t.bot.idle();
  assert.equal(reads, 1, 'read back once, not on every message');
  await t.bot.close();
});

test('rebuildHistory keeps the bot\'s own buttons and caps long chats', () => {
  const msgs = Array.from({ length: 30 }, (_, i) => ({ id: 'm' + i, type: 'text', text: { body: 'msg ' + i }, timestamp: String(1000 - i), kapso: { direction: i % 2 ? 'outbound' : 'inbound', origin: 'cloud_api' } }));
  const turns = rebuildHistory(msgs);
  assert.equal(turns.length, 20);
  assert.equal(turns.at(-1).content, 'msg 0');
  assert.deepEqual(rebuildHistory([{ id: 'b', type: 'interactive', interactive: { type: 'button', body: { text: 'Pick one' } }, timestamp: '5', kapso: { direction: 'outbound', origin: 'cloud_api' } }]),
    [{ role: 'assistant', content: 'Pick one', bot: true }]);
});

test('when the AI cannot answer, the bot never asks to resend: it waits quietly until the team replies', async () => {
  let calls = 0;
  const alerts = [];
  const t = setup({ staffWaitMs: 0, notify: async a => alerts.push(a), answer: async ({ text }) => {
    calls++;
    if (calls === 1) throw new Error('AI down');
    if (calls === 2) return { waitTeam: true, note: 'The bot could not answer this' };
    return 'Reply to ' + text;
  } });
  post(t.bot, event('f1', 'Do you deliver to Kumasi?'));
  await t.bot.idle();
  assert.equal(t.sent.length, 0);
  assert.ok(t.bot.chat(from).waitTeam);
  assert.equal(t.bot.chat(from).paused, true);
  assert.equal(alerts.at(-1).kind, 'attention');
  assert.match(alerts.at(-1).text, /waiting for you/);
  // More messages while it waits: still quiet, no AI spent.
  post(t.bot, event('f2', 'hello?'));
  await t.bot.idle();
  assert.equal(t.sent.length, 0);
  assert.equal(calls, 1);
  assert.equal(alerts.filter(a => a.kind !== 'attention').length, 0, 'they were told already: one more hello is not another alert');
  assert.deepEqual(t.bot.chat(from).history.map(m => m.content), ['Do you deliver to Kumasi?', 'hello?']);
  // Someone on the team replies: the bot attends to the customer again.
  await t.bot.sendTo(from, 'Yes, we deliver to Kumasi in 2 days.');
  assert.equal(t.bot.chat(from).waitTeam, undefined);
  post(t.bot, event('f3', 'How much is it?'));
  await t.bot.idle();
  assert.equal(calls, 2);
  assert.equal(t.sent.length, 1);
  assert.ok(t.bot.chat(from).waitTeam);
  // A reply typed on the shop's phone counts too.
  const sent = { phone_number_id: env.KAPSO_PHONE_NUMBER_ID, message: { id: 'phone1', to: from, timestamp: Math.floor(now / 1000) + 60, type: 'text', text: { body: 'It is GHS 30.' }, kapso: { direction: 'outbound', origin: 'business_app' } } };
  const raw = Buffer.from(JSON.stringify(sent));
  t.bot.accept(raw, { 'x-webhook-event': 'whatsapp.message.sent', 'x-webhook-signature': createHmac('sha256', env.KAPSO_WEBHOOK_SECRET).update(raw).digest('hex') });
  assert.equal(t.bot.chat(from).waitTeam, undefined);
  post(t.bot, event('f4', 'Thanks, I will order'));
  await t.bot.idle();
  assert.equal(t.sent.at(-1), 'Reply to Thanks, I will order');
  await t.bot.close();
});
test('a wait for the team ends by itself when no one replies in time', async () => {
  let clock = now;
  const t = setup({ now: () => clock, teamWaitMs: 30 * 60000, answer: async ({ text }) => (text === 'first' ? { waitTeam: true, note: 'x' } : 'Reply to ' + text) });
  post(t.bot, event('t1', 'first'));
  await t.bot.idle();
  assert.equal(t.sent.length, 0);
  post(t.bot, event('t2', 'still there?'));
  await t.bot.idle();
  assert.equal(t.sent.length, 0);
  clock += 31 * 60000;
  post(t.bot, event('t3', 'anyone?'));
  await t.bot.idle();
  assert.equal(t.sent.at(-1), 'Reply to anyone?');
  assert.equal(t.bot.chat(from).waitTeam, undefined);
  await t.bot.close();
});
