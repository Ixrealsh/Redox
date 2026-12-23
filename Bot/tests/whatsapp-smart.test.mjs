import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { openKapso, inboundContent } from '../kapso.mjs';
import { KapsoError, classify, ensureWebhook, messageBody, plainText, splitText } from '../kapso-api.mjs';
import { assist } from '../assistant.mjs';
import { generateReply } from '../ai-provider.mjs';
import { customerReply } from '../whatsapp.mjs';
import { createTelegramHandler } from '../telegram.mjs';
import { deliveryStep, freshLocation, tokenExpires } from '../delivery.mjs';
import { catalogueReply, extractFacts, inferItems, matchItem, parseAction, rankProducts, sizeAdvice } from '../smart.mjs';

const env = { KAPSO_PHONE_NUMBER_ID: '111111,222222', KAPSO_STATE_FILE: ':memory:', KAPSO_API_KEY: 'test', KAPSO_WEBHOOK_SECRET: 's'.repeat(32) };
const config = { botSecret: 'k'.repeat(32), storeUrl: 'https://example.org' };
const from = '233240000000';
const now = Date.now();
const event = (id, body = 'hi', pid = '111111', extra = {}) => ({ phone_number_id: pid, conversation: { contact_name: 'Ama Mensah' },
  message: { id, from, timestamp: Math.floor(now / 1000), type: 'text', text: { body }, kapso: { direction: 'inbound' }, ...extra } });
const sign = raw => createHmac('sha256', env.KAPSO_WEBHOOK_SECRET).update(raw).digest('hex');
const post = (bot, body, type = 'received') => { const raw = Buffer.from(JSON.stringify(body)); return bot.accept(raw, { 'x-webhook-event': 'whatsapp.message.' + type, 'x-webhook-signature': sign(raw) }); };
function setup(options = {}) {
  const sent = [], alerts = [], asked = [];
  const bot = openKapso(config, env, { now: () => now, debounceMs: 0, staffWaitMs: 0, markRead: async () => {}, notify: async e => alerts.push(e),
    answer: async ({ text, session }) => { asked.push(text); return customerReply({ session, text, from, config, assistant: async () => ({ reply: 'AI says hi' }) }); },
    send: async (_, to, msg, pid) => { sent.push({ to, pid, msg }); return 'wamid.out' + sent.length; }, ...options });
  return { bot, sent, alerts, asked };
}
const shelf = { complete: true, total: 3, products: [
  { slug: 'plain-tee-230', name: '230gsm PLAIN TSHIRT', price: 55, stock: [['Black', 'M', 4], ['Black', 'L', 2], ['White', 'S', null]] },
  { slug: 'heavy-hoodie', name: 'Heavy Hoodie', price: 250, stock: [['Grey', 'XL', 3]] },
  { slug: 'trucker-cap', name: 'Trucker Cap', price: 80, stock: [['Black', 'Qty', 9]] },
] };
const search = async () => ({ total: 3, products: shelf.products.map(p => ({ ...p, stock: undefined, variants: p.stock.map(([color, size, quantity]) => ({ color, size, quantity, available: true })) })) });

test('a burst of quick messages gets one combined answer, on the number it came in on', async () => {
  const t = setup({ debounceMs: 40 });
  post(t.bot, event('a', 'Do you have'));
  post(t.bot, event('b', 'black tees'));
  post(t.bot, event('c', 'in L?', '222222'));
  await new Promise(r => setTimeout(r, 10));
  post(t.bot, event('d', 'please'));
  await t.bot.idle();
  assert.deepEqual(t.asked.sort(), ['Do you have\nblack tees\nplease', 'in L?']);
  assert.deepEqual(t.sent.map(s => s.pid).sort(), ['111111', '222222']);
  assert.equal(t.bot.chat(from).name, 'Ama Mensah');
  await t.bot.close();
});

test('human handoff alerts admins, and the bot keeps answering alongside the team', async () => {
  const t = setup();
  post(t.bot, event('1', 'can I talk to a real person'));
  await t.bot.idle();
  assert.equal(t.sent.length, 1);
  assert.match(t.sent[0].msg.text || t.sent[0].msg, /get someone to sort this out/);
  assert.equal(t.alerts[0].kind, 'human');
  assert.equal(t.alerts[0].phone, from);
  assert.match(t.alerts[0].text, /Ama Mensah/);
  post(t.bot, event('2', 'hello??'));
  await t.bot.idle();
  assert.equal(t.sent.length, 2, 'the bot keeps answering while the team attends');
  assert.equal(t.sent[1].msg, 'AI says hi');
  assert.equal(t.alerts.length, 1, 'no extra alert for a message the bot answered');
  assert.equal(t.bot.chat(from).paused, true, 'the team is still attending (inbox, reminders)');
  await t.bot.sendTo('+' + from, 'Hi Ama, Kofi here.');
  assert.equal(t.sent.length, 3);
  assert.equal(t.bot.chat(from).history.at(-1).content, 'Hi Ama, Kofi here.');
  // Asking for a person again: told the team has it, and the team is alerted again.
  post(t.bot, event('3', 'human'));
  await t.bot.idle();
  assert.match(t.sent[3].msg.text || t.sent[3].msg, /Still on it/);
  assert.equal(t.alerts.at(-1).kind, 'human');
  assert.ok(t.bot.resume(from));
  assert.equal(t.bot.chat(from).paused, false);
  post(t.bot, event('4', 'thanks'));
  await t.bot.idle();
  assert.equal(t.sent.length, 5);
  assert.match(t.sent[4].msg.text || t.sent[4].msg, /welcome|anytime/i);
  await t.bot.close();
});

test('staff cannot free-text a customer outside the 24-hour window', async () => {
  let clock = now;
  const t = setup({ now: () => clock });
  post(t.bot, event('1', 'hi'));
  await t.bot.idle();
  clock = now + 25 * 3600000;
  await assert.rejects(t.bot.sendTo(from, 'Hello again'), /24 hours/);
  await t.bot.close();
});

test('failed deliveries are flagged and reported; our own sent echoes never pause the bot', async () => {
  const t = setup();
  post(t.bot, event('1', 'hi'));
  await t.bot.idle();
  const ownEcho = { phone_number_id: '111111', message: { id: 'wamid.out1', to: from, timestamp: Math.floor(now / 1000), type: 'text', text: { body: 'x' }, kapso: { direction: 'outbound', origin: 'cloud_api' } } };
  post(t.bot, ownEcho, 'sent');
  post(t.bot, { ...ownEcho, message: { ...ownEcho.message, id: 'wamid.script' } }, 'sent');
  assert.equal(t.bot.chat(from).paused, undefined);
  post(t.bot, { phone_number_id: '111111', message: { id: 'wamid.out1', to: from, timestamp: Math.floor(now / 1000), errors: [{ code: 131047, title: 'Re-engagement message' }] } }, 'failed');
  assert.equal(t.bot.chat(from).needsReview, true);
  await new Promise(r => setImmediate(r));
  assert.equal(t.alerts.at(-1).kind, 'failed');
  assert.match(t.alerts.at(-1).text, /24-hour/);
  assert.ok(t.bot.status().lastSendError);
  post(t.bot, { ...ownEcho, message: { ...ownEcho.message, id: 'wamid.phone', timestamp: ownEcho.message.timestamp + 60, kapso: { direction: 'outbound', origin: 'business_app' } } }, 'sent');
  assert.equal(t.bot.chat(from).staffReplied, true, 'a person on the phone is noted');
  assert.equal(t.bot.chat(from).paused, undefined, 'and never silences the bot');
  await t.bot.close();
});

test('interactive replies fall back to text, retryable errors retry, long replies split', async () => {
  const calls = [];
  const t = setup({ buttons: true, send: async (_, to, msg) => {
    calls.push(msg);
    if (typeof msg !== 'string' && msg.buttons) throw new KapsoError('bad interactive', { status: 400, kind: 'REQUEST' });
    if (calls.length === 2) throw new KapsoError('busy', { status: 429, kind: 'RATE_LIMIT', retryable: true });
    return 'id' + calls.length;
  } });
  post(t.bot, event('1', 'hello'));
  await t.bot.idle();
  assert.equal(typeof calls[1], 'string');
  assert.match(calls[2], /welcome to REDOX[\s\S]*Place an order/);
  assert.doesNotMatch(calls[2], /Track my order/);
  assert.equal(t.bot.chat(from).needsReview, undefined);
  assert.deepEqual(splitText('a'.repeat(5000) + '\nb', 4096).map(c => c.length), [4096, 906]);
  await t.bot.close();
});

test('rejects bad signatures; answers probes; reads voice transcripts, captions, pins and buttons', async () => {
  const t = setup();
  const raw = Buffer.from('{}');
  assert.equal(t.bot.accept(raw, { 'x-webhook-signature': 'f'.repeat(64) }), 401);
  assert.equal(t.bot.accept(raw, { 'x-webhook-signature': sign(raw), 'x-webhook-event': 'kapso.probe' }), 200);
  assert.equal(t.bot.accept(raw, { 'x-webhook-signature': 'sha256=' + sign(raw), 'x-webhook-event': 'kapso.probe' }), 200);
  // Voice notes and photos come with their file, for the bot's own AI to read. Kapso's transcript is only a fallback.
  assert.deepEqual(inboundContent({ type: 'audio', audio: { id: 'm1', mime_type: 'audio/ogg; codecs=opus', voice: true }, kapso: { media_url: 'https://api.kapso.ai/media/m1', transcript: { text: 'Do you have hoodies', confidence: 0.9 } } }),
    { media: 'voice note', file: { url: 'https://api.kapso.ai/media/m1', id: 'm1', mime: 'audio/ogg; codecs=opus' }, transcript: 'Do you have hoodies' });
  assert.deepEqual(inboundContent({ type: 'audio', kapso: { transcript: { text: 'mumble', confidence: 0.2 } } }), { media: 'voice note', file: {} });
  assert.deepEqual(inboundContent({ type: 'image', image: { id: 'p1', caption: 'this one in L' } }), { text: 'this one in L', media: 'photo', file: { id: 'p1' } });
  assert.deepEqual(inboundContent({ type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: 'track', title: 'Track my order' } } }), { text: 'Track my order', buttonId: 'track' });
  assert.equal(inboundContent({ type: 'location', location: { latitude: 5.6, longitude: -0.2, name: 'Accra Mall' } }).location.name, 'Accra Mall');
  assert.deepEqual(inboundContent({ type: 'reaction', reaction: { emoji: '👍' } }), {});
  post(t.bot, event('img', '', '111111', { type: 'image', image: { id: 'm1' }, text: undefined }));
  await t.bot.idle();
  // No media AI here: the photo goes to the team quietly, never "I can't open photos".
  assert.equal(t.sent.length, 0);
  assert.ok(t.bot.chat(from).waitTeam);
  await t.bot.close();
});

test('customer flow: buttons, size advice, phone suggestion and pickup handoff', async () => {
  const session = {};
  const ask = async (text, extra = {}) => customerReply({ session, text, from, config, assistant: async () => ({ reply: 'ok' }), request: async () => { throw new Error('offline'); }, ...extra });
  assert.match((await ask('', { buttonId: 'track' })), /order number\? It starts with RD/);
  const sizeHelp = await ask('what size should I get?');
  assert.match(sizeHelp, /chest in inches/);
  session.draft = { items: [{ productSlug: 'plain-tee-230', color: 'Black', size: 'L', quantity: 2 }] };
  // Store pickup is a real order too: name, number, then a priced summary.
  const pickup = await ask('pickup');
  assert.match(pickup, /Store pickup it is/);
  assert.equal(session.awaiting, 'name');
  assert.equal(session.fulfilment, 'pickup');
  delete session.awaiting;
  const s2 = { awaiting: 'name', draft: { shippingAddress: 'Mall' }, selectedLocation: { town: 'Tema', region: 'Greater Accra', confirmed: true, token: 't' } };
  assert.equal(typeof await customerReply({ session: { ...s2, draft: { ...s2.draft } }, text: 'do you have caps', from, config, assistant: async () => ({ reply: 'Yes, caps.' }) }), 'string', 'questions are not taken as names');
  const next = await customerReply({ session: s2, text: 'ama owusu', from, config, request: async () => assert.fail(), assistant: async () => assert.fail() });
  assert.equal(s2.draft.customerName, 'Ama Owusu');
  assert.match(next.text, /0240000000/);
  assert.deepEqual(next.buttons.map(b => b.id), ['yes', 'no']);
  const previewed = [];
  s2.draft.items = [{ productSlug: 'plain-tee-230', color: 'Black', size: 'L', quantity: 1 }];
  const summary = await customerReply({ session: s2, text: '', buttonId: 'yes', from, config, assistant: async () => assert.fail(),
    request: async (_, path, body) => { previewed.push(body.order.customerPhone); return { input: body.order, items: [{ productName: 'Tee', color: 'Black', size: 'L', quantity: 1 }], deliveryFee: 20, total: 75 }; } });
  assert.deepEqual(previewed, ['0240000000']);
  assert.match(summary.text, /Total: GHS 75/);
  assert.deepEqual(summary.buttons.map(b => b.id), ['confirm', 'change']);
  assert.match(await customerReply({ session: s2, text: 'Yes, place it', buttonId: 'confirm', from, config }), /quick check/);
  assert.equal(s2.pauseReason, 'order');
});

test('Place an order: asks what to send, then offers delivery or free store pickup with the store address', async () => {
  const pickup = { enabled: true, name: 'RedoxDesignX store', address: 'Christal Heights Street, Amasaman, Accra', hours: '', readyTime: 'Ready within 24 hours', mapUrl: 'https://www.google.com/maps/search/?api=1&query=redoxdesignx' };
  const previews = [];
  const request = async (_c, path, body) => {
    if (body) { previews.push(body); return { input: { ...body.order, customerName: body.order.customerName, customerPhone: body.order.customerPhone }, items: [{ productName: '230gsm PLAIN TSHIRT', color: 'Black', size: 'L', quantity: 2, unitPrice: 55, lineTotal: 110 }], subtotal: 110, deliveryFee: 0, total: 110 }; }
    assert.equal(path, '/api/integrations/info'); return { delivery: { storePickup: pickup } };
  };
  const session = {};
  const start = await customerReply({ session, text: 'Place an order', buttonId: 'order', from, config, request, assistant: async () => assert.fail('no AI needed') });
  assert.match(start.text, /colour, size and how many/);
  assert.match(start.text, /pick it up at our store for free/);
  assert.match(start.text, /\/shop/);
  assert.equal(session.ordering, true);
  // The basket arrives: one tap to choose delivery or pickup.
  const items = [{ productSlug: 'plain-tee-230', color: 'Black', size: 'L', quantity: 2 }];
  const priced = await customerReply({ session, text: '2 black tees size L', from, config, request, assistant: async () => ({ reply: 'Got it: 2 Plain Tee 230, Black, L, GHS 110.', items }) });
  assert.deepEqual(priced.buttons.map(b => b.id), ['delivery', 'pickup']);
  assert.match(priced.text, /deliver it, or will you pick it up/);
  session.name = 'Ama Mensah';
  const collect = await customerReply({ session, text: 'Pick up at store', buttonId: 'pickup', from, config, request, assistant: async () => assert.fail() });
  assert.match(collect.text, /Christal Heights Street, Amasaman/);
  assert.match(collect.text, /google\.com\/maps/);
  assert.match(collect.text, /What name should we put on the order/);
  assert.deepEqual(collect.buttons.map(b => b.title), ['Use Ama Mensah']);
  const number = await customerReply({ session, text: 'Use Ama Mensah', buttonId: 'usename', from, config, request, assistant: async () => assert.fail() });
  assert.equal(session.draft.customerName, 'Ama Mensah');
  assert.match(number.text, /0240000000\) for order updates/);
  const summary = await customerReply({ session, text: 'yes', buttonId: 'yes', from, config, request, assistant: async () => assert.fail() });
  assert.deepEqual(previews.at(-1).order.deliveryMode, 'pickup');
  assert.equal(previews.at(-1).order.storePickup, true);
  assert.match(summary.text, /Store pickup \(free\): RedoxDesignX store, Christal Heights Street/);
  assert.match(summary.text, /Total: GHS 110/);
  assert.doesNotMatch(summary.text, /Delivery: GHS/);
  assert.equal(session.orderData.fulfilment, 'pickup');
  assert.equal(session.orderData.total, 110);
  const placed = await customerReply({ session, text: 'Yes, place it', buttonId: 'confirm', from, config, request, settings: {} });
  assert.match(placed, /quick check/);
  assert.equal(session.pauseReason, 'order');
  assert.match(session.orderSummary, /Store pickup/);
  // With a basket already, Place an order goes straight to the choice; pickup switched off offers delivery only.
  const s2 = { draft: { items } };
  const off = async () => ({ delivery: { storePickup: { ...pickup, enabled: false } } });
  const choice = await customerReply({ session: s2, text: 'i want to order', from, config, request: off, assistant: async () => assert.fail() });
  assert.deepEqual(choice.buttons.map(b => b.id), ['delivery']);
  assert.match(await customerReply({ session: s2, text: 'pickup', from, config, request: off }), /isn’t available right now/);
  assert.equal(s2.askTown, true);
  // Tracking still works by typing.
  assert.match(await customerReply({ session: {}, text: 'track my order', from, config }), /order number\? It starts with RD/);
});

test('chest measurements give a chart-based size with no model involved', async () => {
  const r = await assist({ customer: true, message: 'my chest is 40 inches', config, search, generate: async () => assert.fail('no AI needed') });
  assert.match(r.reply, /go for L \(40–42 in chest\)/);
  assert.match(r.reply, /between M and L/);
  assert.match(sizeAdvice(48), /bigger than our XL/);
  assert.match(sizeAdvice(33), /XS/);
  assert.match(sizeAdvice(extractFacts('chest 110 cm').chestInches), /go for XL/);
  assert.equal(extractFacts('chest 102cm').chestInches, 40.2);
});

test('when every AI model is down the shopper still gets a real answer from live stock', async () => {
  const r = await assist({ customer: true, message: 'got any hoody in grey xl?', config, search, generate: async () => { throw new Error('all providers down'); } });
  assert.match(r.reply, /Yes, we have this in grey, size XL/);
  assert.match(r.reply, /Heavy Hoodie, GHS 250 \(Grey · XL\)/);
  assert.equal(r.degraded, true);
  const generic = await assist({ customer: true, message: 'what do you have?', config, search, generate: async () => assert.fail('browse needs no AI') });
  assert.match(generic.reply, /Heavy Hoodie, GHS 250/);
  const unknown = await assist({ customer: true, message: 'zzz qqq', config, search, generate: async () => 'still not json' });
  assert.equal(unknown.reply, 'still not json');
});

test('a model that ignores JSON mode twice still answers; slow models hit the WhatsApp time budget', async () => {
  let calls = 0;
  const reply = await generateReply({ message: 'tees?', systemPrompt: 'JSON', env: { MODELFLARE_API_KEY: 'k' }, fetchImpl: async () => {
    calls++;
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'Yes! The 230gsm tee is GHS 55. Which size?' } }] });
  } });
  assert.equal(calls, 2, 'first asks again for JSON, second accepts the plain answer');
  assert.equal(JSON.parse(reply).reply, 'Yes! The 230gsm tee is GHS 55. Which size?');
  const started = Date.now();
  const slow = await assist({ customer: true, message: 'got any hoody in grey xl?', config, search, aiBudgetMs: 50,
    generate: () => new Promise(r => setTimeout(() => r('{"action":"reply","reply":"late"}'), 2000)) });
  assert.ok(Date.now() - started < 1500);
  assert.match(slow.reply, /Heavy Hoodie/);
  assert.equal(slow.degraded, true);
});

test('sloppy model output is repaired and model items are matched to exact live variants', async () => {
  assert.equal(parseAction('Sure! Here you go:\n```json\n{"action":"reply","reply":"Hi"}\n```').reply, 'Hi');
  assert.equal(parseAction('I think {"action": "search", "q": "hoodie"} is best').query, 'hoodie');
  assert.equal(parseAction('{"type":"text","text":"Hello there"}').reply, 'Hello there');
  assert.equal(parseAction('{"action":"answer","message":"Yes"}').action, 'reply');
  assert.equal(parseAction('{"action":"confirm"}').action, 'confirm');
  assert.equal(parseAction('{"action":"reply","reply":"Line one\nLine two"}').reply, 'Line one\nLine two');
  assert.equal(parseAction('{}'), null);
  assert.equal(parseAction('no json here'), null);
  assert.deepEqual(matchItem(shelf.products, { productSlug: 'PLAIN-TEE-230', color: 'black', size: 'l', quantity: 2 }), { productSlug: 'plain-tee-230', productName: '230gsm PLAIN TSHIRT', color: 'Black', size: 'L', quantity: 2 });
  assert.equal(matchItem(shelf.products, { productSlug: 'plain-tee-230', color: 'Red', size: 'L', quantity: 1 }), undefined);
  const r = await assist({ customer: true, message: '2 black tees L', config, search,
    generate: async () => 'Okay! {"action":"reply","reply":"Got it, 2 black tees in L.","items":[{"productSlug":"plain-tee-230","color":"BLACK","size":"l","quantity":2}]}' });
  assert.deepEqual(r.items, [{ productSlug: 'plain-tee-230', productName: '230gsm PLAIN TSHIRT', color: 'Black', size: 'L', quantity: 2 }]);
});

test('the basket is inferred from the conversation when the model forgets it, never when ambiguous', async () => {
  const products = [
    { slug: 'tee-230', name: '230gsm PLAIN TSHIRT', price: 55, stock: [['BLACK', 'L', 5], ['WHITE', 'M', 2]] },
    { slug: 'tee-320', name: '320gsm PLAIN TSHIRT', price: 90, stock: [['BLACK', 'L', 3], ['BLACK', 'XL', 1]] },
  ];
  const history = [{ role: 'user', content: 'how much be the 320 tee' }, { role: 'assistant', content: 'The 320gsm PLAIN TSHIRT is GHS 90. Black in XL is available. How many do you want?' }];
  assert.deepEqual(inferItems(products, 'ok I want 2 black in L', history), [{ productSlug: 'tee-320', productName: '320gsm PLAIN TSHIRT', color: 'BLACK', size: 'L', quantity: 2 }]);
  assert.equal(inferItems(products, 'I want 2 black in L', [{ role: 'assistant', content: 'We have plain tshirts in 230gsm and 320gsm.' }]), undefined, 'two equally likely tees');
  assert.equal(inferItems(products, 'I want 5 black in L', history), undefined, 'only 3 left');
  assert.equal(inferItems(products, 'do you have black?', history), undefined, 'not buying yet');
  const searchTwo = async () => ({ total: 2, products: products.map(p => ({ ...p, stock: undefined, variants: p.stock.map(([color, size, quantity]) => ({ color, size, quantity, available: true })) })) });
  const r = await assist({ customer: true, message: 'ok I want 2 black in L', history, config, search: searchTwo, generate: async () => '{"action":"reply","reply":"Solid choice. Delivery or pickup?"}' });
  assert.deepEqual(r.items, [{ productSlug: 'tee-320', productName: '320gsm PLAIN TSHIRT', color: 'BLACK', size: 'L', quantity: 2 }]);
});

test('a confirmed delivery place older than a day is re-signed instead of breaking every preview', async () => {
  const sign = expires => Buffer.from(JSON.stringify({ kind: 'location', expires })).toString('base64url') + '.sig';
  const place = { town: 'Nsawam', region: 'Eastern', deliveryMode: 'outside-accra', confirmed: true, token: sign(Date.now() - 1000) };
  const lookups = [];
  const request = async (_, path, body) => {
    if (path.startsWith('/api/integrations/locations')) { lookups.push(path); return { locations: [{ ...place, confirmed: undefined, token: sign(Date.now() + 86400000) }, { ...place, town: 'Nsawam Road', token: 'x' }] }; }
    assert.notEqual(body.locationToken, place.token, 'never preview with the expired signature');
    return { input: body.order, items: [{ productName: 'Tee', color: 'Black', size: 'L', quantity: 1 }], deliveryFee: 30, total: 120, subtotal: 90 };
  };
  const fresh = await freshLocation(place, request, config);
  assert.equal(fresh.confirmed, true);
  assert.ok(tokenExpires(fresh.token) > Date.now());
  assert.deepEqual(lookups, ['/api/integrations/locations?query=Nsawam&region=Eastern']);
  assert.equal((await freshLocation({ ...place, token: sign(Date.now() + 3600000) }, async () => assert.fail('still valid'), config)).town, 'Nsawam');
  assert.equal((await freshLocation({ ...place, token: 'unreadable' }, async () => assert.fail('left alone'), config)).token, 'unreadable');
  assert.equal(await freshLocation(place, async () => ({ locations: [] }), config), null);
  // The store later added the town to its own delivery list: same place, new option, priced fresh at preview.
  const listed = { town: 'Nsawam', city: 'Nsawam Adoagyire', region: 'Eastern', deliveryMode: 'standard', deliveryLocationId: 'nsawam-eastern', token: sign(Date.now() + 86400000) };
  assert.deepEqual(await freshLocation({ ...place, relayArea: 'old' }, async () => ({ locations: [listed] }), config), { ...listed, confirmed: true });
  assert.equal(await freshLocation(place, async () => ({ locations: [listed, { ...listed, deliveryLocationId: 'nsawam-2' }] }), config), null, 'two options: ask again');
  assert.equal(await freshLocation(place, async () => ({ locations: [{ ...listed, region: 'Central' }] }), config), null, 'another region is not the same place');
  const session = { selectedLocation: place, draft: { customerName: 'Ama', customerPhone: '0240000000', shippingAddress: 'Morbile station', items: [{ productSlug: 'tee', color: 'Black', size: 'L', quantity: 1 }] } };
  const step = await deliveryStep(session, '/draft', request, config);
  assert.match(step.reply, /GHS 90 \+ 30 delivery = GHS 120/);
  assert.ok(tokenExpires(session.selectedLocation.token) > Date.now(), 'the renewed place is kept for next time');
  const wa = { selectedLocation: place, draft: { ...session.draft } };
  assert.match((await customerReply({ session: wa, text: 'Name: Ama', from, config, request, assistant: async () => assert.fail() })).text, /Total: GHS 120/);
  const gone = { selectedLocation: place, draft: { ...session.draft } };
  assert.match(await customerReply({ session: gone, text: 'Name: Ama', from, config, request: async (_, path) => path.includes('locations') ? { locations: [] } : assert.fail(), assistant: async () => assert.fail() }), /confirm your delivery town again/);
  assert.equal(gone.selectedLocation, undefined);
});

test('product matching understands synonyms, colours, sizes and budgets', () => {
  assert.equal(rankProducts(shelf.products, 'any t-shirts?')[0].slug, 'plain-tee-230');
  assert.equal(rankProducts(shelf.products, 'hoody in grey xl')[0].slug, 'heavy-hoodie');
  assert.equal(rankProducts(shelf.products, 'tracker cap')[0].slug, 'trucker-cap');
  assert.equal(rankProducts(shelf.products, 'hoodie under 100').length, 0);
  assert.deepEqual(extractFacts('I want 3 black tees size M under GHS 120'), { sizes: ['M'], colours: ['black'], quantity: 3, budget: 120 });
  assert.equal(extractFacts('how much be the 320 tee').quantity, undefined);
  assert.equal(extractFacts('ok I want 2 black in L').quantity, 2);
  assert.equal(extractFacts('2 in XL please').quantity, 2);
  assert.equal(extractFacts('give me two white tees').quantity, 2);
  assert.equal(extractFacts('150 pieces for my church event').quantity, 150);
  assert.equal(extractFacts('320gsm in black size L').quantity, undefined);
  assert.match(catalogueReply(shelf, 'red hoodie'), /don't have red/);
});

test('the AI context leads with the best-matching products and shopper facts', async () => {
  let seen;
  await assist({ customer: true, message: 'is the hoody warm enough for harmattan', config, search, customerName: 'Ama',
    generate: async ({ storeContext, systemPrompt }) => { seen = { storeContext, systemPrompt }; return '{"action":"reply","reply":"GHS 250"}'; } });
  assert.equal(Object.keys(seen.storeContext)[0], 'relevantProducts');
  assert.equal(seen.storeContext.relevantProducts[0].name, 'Heavy Hoodie');
  assert.deepEqual(seen.storeContext.relevantProducts[0].inStock, { Grey: 'XL(3)' });
  assert.equal(seen.storeContext.customerName, 'Ama');
  assert.match(seen.systemPrompt, /Examples of style and format/);
  // A plain price question is answered from the shelf, with no AI call at all.
  const quick = await assist({ customer: true, message: 'how much is the hoody', config, search, generate: async () => assert.fail('no AI for a price') });
  assert.match(quick.reply, /\*Heavy Hoodie\* is \*GHS 250\*/);
});

test('webhook registration updates our old receiver, switches off duplicates and leaves others alone', async () => {
  const calls = [];
  const hooks = [
    { id: 'old', url: 'https://old.trycloudflare.com/webhooks/kapso', kind: 'kapso', active: true, events: ['whatsapp.message.received'] },
    { id: 'dupe', url: 'https://older.example/webhooks/kapso', kind: 'kapso', active: true, events: ['whatsapp.message.received'] },
    { id: 'crm', url: 'https://crm.example/hook', kind: 'kapso', active: true, events: ['whatsapp.message.received'] },
  ];
  const fetcher = async (url, init) => { calls.push([init.method, url.replace('https://api.kapso.ai/platform/v1/whatsapp/phone_numbers/111111/webhooks', ''), init.body && JSON.parse(init.body)]); return Response.json({ data: init.method === 'GET' ? hooks : {} }); };
  const result = await ensureWebhook(env, '111111', 'https://new.trycloudflare.com/webhooks/kapso', fetcher);
  assert.equal(result.action, 'moved');
  assert.deepEqual(result.otherActiveReceivers, ['crm.example']);
  assert.deepEqual(calls.map(c => c[0] + ' ' + c[1]), ['GET ?per_page=100', 'PATCH /old', 'PATCH /dupe']);
  assert.equal(calls[1][2].whatsapp_webhook.url, 'https://new.trycloudflare.com/webhooks/kapso');
  assert.equal(calls[1][2].whatsapp_webhook.secret_key, env.KAPSO_WEBHOOK_SECRET);
  assert.deepEqual(calls[2][2], { whatsapp_webhook: { active: false } });
  const created = [];
  const r2 = await ensureWebhook(env, '111111', 'https://bot.onrender.com/webhooks/kapso', async (url, init) => { created.push(init.method); return Response.json({ data: init.method === 'GET' ? [] : {} }); });
  assert.equal(r2.action, 'created');
  assert.deepEqual(created, ['GET', 'POST']);
  await assert.rejects(ensureWebhook(env, '111111', 'http://insecure.example/webhooks/kapso', fetcher), /https/);
});

test('Kapso errors explain the real cause; interactive bodies respect WhatsApp limits', () => {
  assert.equal(classify(422, { error: { message: 'Cannot send non-template messages outside the 24-hour window.', code: 131047 } }).code, 'WINDOW_CLOSED');
  assert.equal(classify(400, { error: 'Active sandbox session required to send messages' }).code, 'SANDBOX_SESSION');
  assert.equal(classify(401, { error: 'Unauthorized' }).code, 'AUTH');
  assert.equal(classify(503, {}).retryable, true);
  const body = messageBody('233', { text: 'Pick', buttons: [1, 2, 3, 4].map(i => ({ id: 'b' + i, title: 'A very long button title ' + i })) });
  assert.equal(body.interactive.action.buttons.length, 3);
  assert.ok(body.interactive.action.buttons.every(b => b.reply.title.length <= 20));
  const list = messageBody('233', { text: 'Where?', list: { rows: Array.from({ length: 12 }, (_, i) => ({ id: 'loc:' + i, title: 'Place ' + i })) } });
  assert.equal(list.interactive.action.sections[0].rows.length, 10);
  assert.equal(messageBody('233', { text: 'x'.repeat(1100), buttons: [{ id: 'a', title: 'A' }] }).type, 'text');
  assert.equal(plainText({ text: 'Is this right?', buttons: [{ id: 'yes', title: 'Yes' }, { id: 'no', title: 'No' }] }), 'Is this right?\n(Yes / No)');
});

test('Telegram admins answer WhatsApp customers by replying to alerts or with /wasay; others cannot', async () => {
  const relayed = [], notes = [];
  const state = { users: {}, waAlerts: { 500: from } };
  const whatsapp = { sendTo: async (phone, text) => relayed.push([phone, text]), resume: () => true, pause: () => true, list: () => [], chat: () => ({}),
    status: () => ({ numbers: ['111111'], testSenders: [], lastWebhook: { at: Date.now(), event: 'whatsapp.message.received' }, queued: 0, chats: 1 }) };
  const handle = createTelegramHandler({ state, save: async () => {}, config, adminIds: ['7'], whatsapp, api: async (method, body) => { notes.push(body.text); return { message_id: 9 }; } });
  const msg = (text, id = 7, reply) => handle({ message: { message_id: 1, text, from: { id }, chat: { id, type: 'private' }, ...(reply ? { reply_to_message: { message_id: reply } } : {}) } });
  await msg('Yes we have it in L', 8, 500);
  assert.equal(relayed.length, 0);
  await msg('Yes we have it in L', 7, 500);
  await msg('/wasay +233240000001 Your parcel left today');
  assert.deepEqual(relayed, [[from, 'Yes we have it in L'], ['233240000001', 'Your parcel left today']]);
  await msg('/wabot 233240000000');
  assert.match(notes.at(-1), /attending to \+233240000000 again/);
  await msg('/wastatus');
  assert.match(notes.at(-1), /Last webhook: 0 min ago/);
});
