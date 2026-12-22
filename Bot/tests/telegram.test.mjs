import test from 'node:test';
import assert from 'node:assert/strict';
import { createTelegramHandler, splitReply } from '../telegram.mjs';
import { generateReply } from '../ai-provider.mjs';
import { assist, summarizeOrder } from '../assistant.mjs';

const preview = { smsChoice: true, token: 'signed-token', total: 100, subtotal: 100, discount: 0, deliveryFee: 0, input: { customerName: 'Ama', customerPhone: '0240000000', paymentMethod: 'CASH', deliveryMode: 'pickup' }, items: [{ productName: 'Shirt', color: 'Black', size: 'M', quantity: 1, lineTotal: 100 }] };
function setup(initialUsers = {}, assistantOverride, requestOverride) {
  const state = { users: initialUsers }, sent = [], writes = [], requests = [], questions = [];
  let messageId = 0, outgoingId = 10000;
  const handler = createTelegramHandler({ state, save: async () => writes.push(JSON.stringify(state)), api: async (method, body) => { const result = { message_id: ++outgoingId }; sent.push({ method, body, result }); return result; }, config: {}, adminIds: ['7'], assistant: assistantOverride || (async ({ message, history }) => { questions.push({ message, history: structuredClone(history) }); return message === 'order' ? { preview } : { reply: 'Yes, which size?' }; }), request: requestOverride || (async (...args) => { requests.push(args); return { smsSent: args[2].sendSmsNow, order: { id: 1, orderNumber: 'RD-1', price: 100, status: 'Pending' } }; }) });
  const message = (text, id = 7, type = 'private', replyTo) => handler({ message: { message_id: ++messageId, text, from: { id }, chat: { id, type }, ...(replyTo ? { reply_to_message: typeof replyTo === "object" ? replyTo : { message_id: replyTo } } : {}) } });
  const click = data => handler({ callback_query: { id: 'q', data, from: { id: 7 }, message: { chat: { id: 7, type: 'private' } } } });
  return { state, sent, writes, requests, questions, message, click, current: () => state.users[7].conversations[state.users[7].activeThread] };
}

test('confirmed station and WhatsApp details survive without AI or a second map lookup', async () => {
  const location = { town:'Nsawam', region:'Eastern', deliveryMode:'outside-accra', token:'signed', source:'Map' };
  const item = { productSlug:'tee', quantity:1, color:'BLACK', size:'XL' };
  const calls = [];
  const t = setup({}, async () => assert.fail('Should not use AI'), async (_, path, body) => {
    calls.push(path);
    if (path.includes('locations')) return {locations:[location]};
    assert.equal(body.action, 'preview');
    assert.equal(body.locationToken, 'signed');
    assert.deepEqual(body.order.items, [item]);
    assert.equal(body.order.shippingAddress, 'Morbile station');
    return {...preview, input:body.order, subtotal:90, deliveryFee:body.separateDelivery ? 0 : 10,
      total:body.separateDelivery ? 90 : 100, separateDelivery:body.separateDelivery};
  });
  await t.message('/location Nsawam');
  const s = t.current();
  s.draft = { items:[item] };
  await t.click('loc:' + s.locationChoice.nonce + ':0');
  await t.click('locyes:' + s.locationChoice.nonce);
  await t.message('[12/18, 1:58 PM] Buyer 0997: Station: Morbile [12/18, 1:58 PM] Buyer 0997: Nsawam Morbile');
  assert.equal(s.draft.shippingAddress, 'Morbile station');
  await t.message('Nsawam Morbile');
  await t.message('Name :Ama Test Location: Nsawam Morbile Number: 0240000000');
  assert.equal(s.draft.customerName, 'Ama Test');
  assert.equal(s.draft.customerPhone, '0240000000');
  await t.message('Name :Ama Test\nLocation: Nsawam Morbile\nNumber: 0240000000\n\nJust set it like this, delivery fee would be paid manually so just set let proceed with his order!');
  assert.equal(s.failedRequest, undefined);
  assert.match(s.lastReply, /GHS 90\nDelivery separate/);
  await t.message('/included');
  assert.match(s.lastReply, /GHS 100/);
  await t.message('I will pay later');
  await t.message('/draft');
  assert.match(s.lastReply, /GHS 100\nPayment pending/);
  assert.equal(s.pending, undefined);
  assert.equal(s.draft.paymentMethod, undefined);
  await t.message("Delivery to nsawam isn't 10ghc remove it, we would call the person pay manually");
  await t.message('/draft');
  assert.match(s.lastReply, /GHS 90\nDelivery separate/);
  assert.equal(s.pending, undefined);
  await t.message('MTN MoMo');
  assert.equal(s.pending.preview.total, 90);
  assert.match(s.lastReply, /Delivery payable separately/);
  assert.equal(s.pending.preview.input.momoNetwork, 'MTN');
  assert.equal(s.pending.customerConfirmed, false);
  assert.equal(calls.filter(p => p.includes('locations')).length, 1);
  await t.message('/cancel');
  assert.equal(s.draft, undefined);
  assert.equal(s.selectedLocation, undefined);
});

test('numbered community retries bypass AI, keep the landmark and isolate a new customer', async () => {
  const message = 'Yh Tema community 7 TGNE';
  for (const action of ['locno','locnew','locyes']) {
    const original = {history:[], failedRequest:{message,history:[]},
      draft:{customerName:'Ama', shippingAddress:'Station', separateDelivery:true},
      selectedLocation:{town:'Nsawam',confirmed:true}};
    const t = setup({7:{activeThread:'old',conversations:{old:original}}}, async () => assert.fail('No AI'), async (_,path) => {
      assert.equal(path, '/api/integrations/locations?query=Tema%20Community%207');
      return {locations:[{town:'Tema',region:'Greater Accra',source:'Suggested spelling',deliveryMode:'standard',token:'signed'}]};
    });
    await t.message('/retry');
    assert.match(t.sent.at(-1).body.text,/Tema, Community 7, TGNE, Greater Accra/);
    assert.equal(original.selectedLocation.town,'Nsawam');
    await t.click(action + ':' + original.locationChoice.nonce);
    if (action !== 'locyes') {
      assert.equal(original.selectedLocation.town,'Nsawam');
      assert.equal(original.draft.shippingAddress,'Station');
      assert.equal(original.draft.separateDelivery,true);
    }
    if (action !== 'locno') {
      assert.equal(t.current().draft.customerName,action === 'locnew' ? undefined : 'Ama');
      assert.equal(t.current().draft.shippingAddress,'Community 7, TGNE');
      assert.equal(t.current().draft.separateDelivery,undefined);
      assert.equal(t.current().selectedLocation.town,'Tema');
    }
  }
});

test('pasted correction, numbered station and separate delivery work offline from AI across restarts', async () => {
  const location = {town:'Nsawam',city:'Nsawam Adoagyire',region:'Eastern',deliveryMode:'outside-accra',source:'Map',token:'signed'};
  const draft = {customerName:'Ama Test',customerPhone:'0240000000',shippingAddress:'Community 7',items:[{productSlug:'tee',color:'Black',size:'XL',quantity:1}]};
  const old = {history:[],draft,selectedLocation:{town:'Tema',confirmed:true},payLater:true};
  const noAI = async () => assert.fail('Unexpected AI');
  const requests=[];
  const request=async (_,path,body)=>{
    requests.push(path);
    if (!body) return {locations:[location,{...location,town:'District',token:'second'}]};
    assert.equal(body.action,'preview');
    assert.equal(body.locationToken,'signed');
    assert.equal(body.order.shippingAddress,'Morbile station');
    assert.equal(body.separateDelivery,true);
    return {...preview,input:body.order,separateDelivery:true};
  };
  const t=setup({7:{activeThread:'key',conversations:{key:old}}},noAI,request);
  await t.message('Here is the correctionn\nAma Test · 0240000000\nNsawam, Morbile station, Eastern\n320gsm PLAIN TSHIRT XL — Black ×1\nTotal: GHS 1\nPayment pending.');
  assert.equal(requests[0],'/api/integrations/locations?query=Nsawam&region=Eastern');
  await t.message('1, but not 10ghc we would call the person so they pay the delivery manually');
  assert.equal(old.selectedLocation.town,'Tema');
  assert.match(old.lastReply,/Morbile station[\s\S]+payable separately/);
  const resumed=setup(JSON.parse(JSON.stringify(t.state.users)),noAI,request);
  await resumed.message('/retry');
  await resumed.message('/draft');
  assert.equal(requests.length,1);
  await resumed.click('locyes:'+resumed.current().locationChoice.nonce);
  assert.equal(resumed.current().selectedLocation.town,'Nsawam');
  assert.match(resumed.current().lastReply,/Total: GHS 100\nDelivery separate/);
  assert.equal(resumed.current().pending,undefined);
  await resumed.message('Yes payment is made now so let create the order well and good');
  assert.match(resumed.current().lastReply,/cash, bank transfer or MoMo/);
  assert.equal(requests.length,2);
});

test('failed location search retains the confirmed town and draft', async () => {
  const t = setup({}, async () => ({ locations: {locations:[]} }));
  await t.message('/newcustomer');
  const s = t.current();
  s.selectedLocation = { town:'Adum', confirmed:true };
  s.draft = { shippingAddress:'Main street' };
  await t.message('Can we change the destination?');
  assert.equal(s.selectedLocation.town, 'Adum');
  assert.equal(s.draft.shippingAddress, 'Main street');
});

test('only allowed admins in private chats can use the bot', async () => {
  const t = setup(); await t.message('order', 8); await t.message('order', 7, 'group');
  assert.equal(t.sent.length, 0); assert.equal(t.requests.length, 0); assert.deepEqual(t.state.users, {});
});
test('order needs customer confirmation then payment confirmation; duplicate buttons cannot save twice', async () => {
  const t = setup(); await t.message('order');
  const nonce = t.current().pending.nonce;
  await t.click(`sms:${nonce}`); assert.equal(t.requests.length, 0);
  await t.click(`customer:${nonce}`); assert.equal(t.requests.length, 0);
  await t.click(`sms:${nonce}`); assert.equal(t.requests.length, 1);
  assert.equal(t.requests[0][2].token, 'signed-token');
  await t.click(`sms:${nonce}`); assert.equal(t.requests.length, 1);
});
test('any question works without setup and new text invalidates old order buttons', async () => {
  const t = setup(); await t.message('order'); const nonce = t.current().pending.nonce;
  await t.message('Do you have red shirts?');
  await t.click(`customer:${nonce}`); await t.click(`sms:${nonce}`); assert.equal(t.requests.length, 0);
  await t.message('What delivery options are there for a different customer?');
  assert.deepEqual(t.questions.map(q => q.message), ['order', 'Do you have red shirts?', 'What delivery options are there for a different customer?']);
  assert.equal('sessions' in t.state.users[7], false);
  await t.message('/reset'); assert.equal(t.current().history.length, 0);
});
test('legacy selected customers are not imported into the mixed-question workspace', async () => {
  const t = setup({ 7: { active: 'ama', sessions: { ama: { history: [{ role: 'user', content: 'Private details from old chat' }], pending: { nonce: 'old' } } } } });
  await t.message('What sizes are available?');
  assert.deepEqual(t.questions[0].history, []);
  assert.equal('sessions' in t.state.users[7], false);
  await t.click('paid:old'); assert.equal(t.requests.length, 0);
});
test('help and old commands no longer ask the admin to select a customer', async () => {
  const t = setup(); await t.message('/start');
  assert.ok(t.sent.some(m => /Reply to an earlier message/.test(m.body.text)));
  // The menu keyboard stays under the message box, and the panel comes with it.
  assert.ok(t.sent.some(m => m.body.reply_markup?.keyboard?.flat().some(b => b.text === '💬 Chats')));
  assert.match(t.sent.at(-1).body.text, /REDOX control panel/);
  await t.message('/new'); assert.match(t.sent.at(-1).body.text, /No need/);
  await t.message('/customer Ama'); assert.match(t.sent.at(-1).body.text, /No need/);
  await t.message('hello'); assert.equal(t.questions.length, 1);
});
test('copy button uses exact reply and splitting never loses long reply text', async () => {
  const t = setup(); await t.message('hello');
  const last = t.sent.at(-1).body;
  assert.equal(last.reply_markup.inline_keyboard[0][0].copy_text.text, last.text);
  const text = '🙂 Hello\n'.repeat(2000);
  const chunks = splitReply(text); assert.equal(chunks.join(''), text); assert.ok(chunks.every(c => c.length <= 3900));
});
test('Gemini receives pasted text in the correct content shape', async () => {
  let request;
  const reply = await generateReply({ message: 'Black shirt?', history: [], storeContext: {}, env: { AI_PROVIDER: 'gemini', AI_MODEL: 'configured-model', GEMINI_API_KEY: 'test' }, fetchImpl: async (_url, options) => { request = JSON.parse(options.body); return Response.json({ candidates: [{ content: { parts: [{ text: 'Which size?' }] } }] }); } });
  assert.equal(request.contents[0].parts[0].text, 'Black shirt?'); assert.equal(reply, 'Which size?');
});
test('assistant searches live data and passes errors back without inventing results', async () => {
  let calls = 0;
  const result = await assist({ message: 'stock?', history: [], config: { storeUrl: 'https://store.example' }, search: async () => { throw new Error('Store offline'); }, generate: async ({ storeContext, systemPrompt }) => {
    assert.match(systemPrompt, /DIFFERENT customers here/);
    assert.match(systemPrompt, /Never transfer a previous customer's/);
    if (calls++ === 0) return JSON.stringify({ action: 'search', query: 'shirt' });
    assert.equal(storeContext.results[0].error, 'Store offline'); return JSON.stringify({ action: 'reply', reply: 'I cannot check stock right now.' });
  } });
  assert.equal(result.reply, 'I cannot check stock right now.');
});


test('reply routing restores only the selected conversation, including after restart', async () => {
  const t = setup();
  await t.message('/newcustomer Ama wants a black shirt');
  const amaReply = t.sent.at(-1).result.message_id;
  await t.message('/newcustomer Kofi wants a white shirt');
  assert.deepEqual(t.questions.at(-1).history, []);
  await t.message('Make it large', 7, 'private', amaReply);
  const history = t.questions.at(-1).history;
  assert.ok(history.some(m => m.content.includes('Ama')));
  assert.ok(!history.some(m => m.content.includes('Kofi')));
  const resumed = setup(JSON.parse(JSON.stringify(t.state.users)));
  await resumed.message('Two please', 7, 'private', amaReply);
  assert.ok(resumed.questions.at(-1).history.some(m => m.content === 'Make it large'));
  assert.ok(!resumed.questions.at(-1).history.some(m => m.content.includes('Kofi')));
});
test('standalone newcustomer isolates context; replies to incoming messages also work', async () => {
  const t = setup(); await t.message('Ama details');
  await t.message('/newcustomer'); await t.message('Kofi details');
  assert.deepEqual(t.questions.at(-1).history, []);
  await t.message('Follow up for Ama', 7, 'private', 1);
  assert.ok(t.questions.at(-1).history.some(m => m.content === 'Ama details'));
  assert.ok(!t.questions.at(-1).history.some(m => m.content === 'Kofi details'));
  const count = t.questions.length;
  await t.message('yes', 7, 'private', 999999);
  assert.equal(t.questions.length, count);
  assert.match(t.sent.at(-1).body.text, /earlier details/);
});
test('payment buttons retain the original order after switching customers', async () => {
  const t = setup(); await t.message('order'); const nonce = t.current().pending.nonce;
  await t.message('/newcustomer Another customer question');
  await t.click(`customer:${nonce}`); assert.equal(t.requests.length, 0);
  await t.click(`sms:${nonce}`); assert.equal(t.requests.length, 1);
  assert.match(t.sent.at(-1).body.text, /#(?:<b>)?RD-1/);
  await t.click(`sms:${nonce}`); assert.equal(t.requests.length, 1);
});
test('customer payment claims never place orders', async () => {
  const t = setup(); await t.message('order'); await t.message('yes paid');
  assert.equal(t.requests.length, 0);
});
test('name lookup gives choices and full details remain optional', async () => {
  const order = { id: 3, orderNumber: 'RD-3', customerName: 'Ama', status: 'Processing', paymentStatus: 'paid', price: 100, customerPhone: '0240000000', shippingAddress: 'Private address', items: [] };
  assert.match(summarizeOrder({ order }), /Payment: paid/);
  assert.ok(!summarizeOrder({ order }).includes(order.customerPhone));
  assert.match(summarizeOrder({ order }, true), /Private address/);
  assert.match(summarizeOrder({ matches: [order, { ...order, id: 4, orderNumber: 'RD-4' }], hasMore: true }), /More matches/);
  const paths = [];
  const result = await assist({ message: 'Ama', history: [], config: { storeUrl: 'https://store.example' }, search: async () => ({products:[],total:0}), generate: async () => JSON.stringify({ action: 'status', name: 'Ama' }), request: async (_config, path) => { paths.push(path); return { order }; } });
  assert.equal(paths[0], '/api/integrations/orders?name=Ama');
  assert.match(result.reply, /RD-3/);
});

test('explicit order numbers and fresh numeric IDs bypass AI and use live status', async () => {
  for (const message of ['RD-42', '#RD-42', '42']) {
    let path;
    const result = await assist({ message, history: [], config: {}, generate: async () => { throw new Error('AI must not be needed'); }, request: async (_config, url) => { path = url; return { order: { id: 42, status: 'Shipped', paymentStatus: 'paid', price: 100 } }; } });
    assert.equal(path, `/api/integrations/orders?reference=${encodeURIComponent(message)}`);
    assert.match(result.reply, /Shipped/);
  }
});


test('failed requests keep details and retry with the original conversation', async () => {
  let calls = 0;
  const t = setup({}, async ({ message, history }) => {
    assert.equal(message, 'Full order details'); assert.deepEqual(history, []);
    if (calls++ === 0) throw Object.assign(new Error('slow'), { name: 'TimeoutError' });
    return { reply: 'Ready to review.' };
  });
  await t.message('Full order details');
  assert.equal(t.current().failedRequest.message, 'Full order details');
  assert.match(t.sent.at(-1).body.text, /timed out/);
  await t.message('/retry');
  assert.equal(calls, 2); assert.equal(t.current().failedRequest, undefined);
  assert.equal(t.current().history.filter(m => m.role === 'user').length, 1);
});
test('location choice requires customer confirmation and remains isolated per conversation', async () => {
  const location = { town: 'Adum', city: 'Kumasi', region: 'Ashanti', deliveryMode: 'standard', token: 'signed', source: 'Store delivery list' };
  const t = setup({}, async () => ({ locations: { locations: [location] } }));
  await t.message('Adumm'); const original = t.current(); const nonce = original.locationChoice.nonce;
  await t.click(`loc:${nonce}:0`);
  assert.equal(original.selectedLocation, undefined);
  assert.match(t.sent.at(-1).body.text, /City: Kumasi/);
  await t.message('/newcustomer');
  await t.click(`locyes:${original.locationChoice.nonce}`);
  assert.equal(original.selectedLocation.confirmed, true);
  assert.equal(original.selectedLocation.token, 'signed');
  assert.equal(t.requests.length, 0);
});
test('AI daily quota errors are clear and do not repeatedly consume requests', async () => {
  let calls = 0;
  await assert.rejects(generateReply({ message: 'Hi', env: { AI_PROVIDER: 'gemini', AI_MODEL: 'model', GEMINI_API_KEY: 'test' }, fetchImpl: async () => {
    calls++; return Response.json({ error: { details: [{ violations: [{ quotaId: 'RequestsPerDay-FreeTier' }] }] } }, { status: 429 });
  }, sleep: async () => {} }), error => error.code === 'AI_DAILY_QUOTA');
  assert.equal(calls, 1);
});
test('transient AI failure retries once; JSON mode excludes thought content', async () => {
  let calls = 0;
  const reply = await generateReply({ message: 'Hi', systemPrompt: 'JSON only', env: { AI_PROVIDER: 'gemini', AI_MODEL: 'model', GEMINI_API_KEY: 'test' }, fetchImpl: async (_url, options) => {
    assert.equal(JSON.parse(options.body).generationConfig.responseMimeType, 'application/json');
    if (calls++ === 0) return Response.json({}, { status: 503 });
    return Response.json({ candidates: [{ content: { parts: [{ thought: true, text: 'private provider reasoning' }, { text: '{"action":"reply","reply":"Hi"}' }] } }] });
  }, sleep: async () => {} });
  assert.equal(calls, 2); assert.equal(JSON.parse(reply).reply, 'Hi'); assert.ok(!reply.includes('private'));
});
test('malformed AI JSON is repaired without losing the request', async () => {
  let calls = 0;
  const result = await assist({ message: 'hello', config: { storeUrl: 'https://shop.example' }, search: async () => ({products:[],total:0}), generate: async () => calls++ === 0 ? 'not JSON' : '{"action":"reply","reply":"Hello"}' });
  assert.equal(result.reply, 'Hello'); assert.equal(calls, 2);
});

test('rate limit switches Gemini keys, then network failure uses only ModelFlare credentials', async () => {
  const env = { AI_PROVIDER: 'gemini', AI_MODEL: 'gemini-3.1-flash-lite', GEMINI_API_KEY: 'one', GEMINI_BACKUP_API_KEY: 'two', MODELFLARE_API_KEY: 'three' };
  const seen = [];
  const reply = await generateReply({ env, systemPrompt: 'JSON', message: 'Hi', fetchImpl: async (url, options) => {
    const key = options.headers['x-goog-api-key'];
    seen.push(key || options.headers.authorization);
    if (key === 'one') return Response.json({}, { status: 429 });
    if (key === 'two') throw new TypeError('offline');
    assert.equal(url, 'https://modelflare.dev/v1/chat/completions');
    assert.equal(JSON.parse(options.body).model, 'deepseek-v4.1-flash');
    return Response.json({ choices: [{ message: { content: '{"action":"reply","reply":"Hi"}' } }] });
  } });
  assert.deepEqual(seen, ['one','two','Bearer three']);
  assert.equal(JSON.parse(reply).reply, 'Hi');
});

test('a slow AI gets company: the next one answers first and the slow one is cut off', async () => {
  const env = { AI_PROVIDER: 'gemini', AI_MODEL: 'gemini-4-hydrogen', GEMINI_API_KEY: 'slow', MODELFLARE_API_KEY: 'fast', AI_HEDGE_MS: '30' };
  let slowAborted = false;
  const started = Date.now();
  const reply = await generateReply({ env, systemPrompt: 'JSON', message: 'Hi', fetchImpl: (url, options) => {
    if (options.headers['x-goog-api-key'] === 'slow') return new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => { slowAborted = true; reject(options.signal.reason); });
    });
    return Promise.resolve(Response.json({ choices: [{ message: { content: '{"action":"reply","reply":"Fast hello"}' } }] }));
  } });
  assert.equal(JSON.parse(reply).reply, 'Fast hello');
  assert.ok(Date.now() - started < 2000);
  assert.equal(slowAborted, true);
  // The slow provider was stopped by us, not broken: it keeps its place next time.
  const order = [];
  await generateReply({ env: { ...env, AI_HEDGE_MS: '0' }, message: 'Hi', fetchImpl: async (_url, options) => {
    order.push(options.headers['x-goog-api-key'] || 'modelflare');
    return Response.json({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] });
  } });
  assert.equal(order[0], 'slow');
});

test('unmapped old text starts isolated context and links later replies', async () => {
  const t = setup();
  await t.message('Different customer');
  await t.message('Make it blue', 7, 'private', {message_id: 456, text: 'One red shirt'});
  assert.equal(t.questions.at(-1).history.length, 1);
  assert.match(t.questions.at(-1).history[0].content, /One red shirt/);
  await t.message('Size L', 7, 'private', 456);
  assert.ok(t.questions.at(-1).history.some(m => m.content === 'Make it blue'));
  assert.equal(t.requests.length, 0);
});

test('Claude first, then ModelFlare Flash, then Gemini when unavailable', async () => {
  const models = [];
  const env = { AI_PROVIDER: 'gemini', AI_MODEL: 'gemini-3.1-flash-lite', GEMINI_API_KEY: 'test', MODELFLARE_API_KEY: 'test', MODELFLARE_CLAUDE_MODEL: 'claude-haiku-4-5' };
  const answer = await generateReply({ env, message: 'Hi', fetchImpl: async (url, options) => {
    const model = JSON.parse(options.body).model;
    models.push(model || 'gemini');
    if (model) return Response.json({}, {status: 403});
    return Response.json({ candidates: [{content: {parts: [{text: 'Ready'}]}}] });
  }});
  assert.deepEqual(models, ['claude-haiku-4-5','deepseek-v4.1-flash','gemini']);
  assert.equal(answer, 'Ready');
});

test('stock is fresh across follow-ups, including later pages, with no sold-out alternatives', async () => {
  let quantity = 4;
  const search = async (_config, query, offset) => {
    assert.equal(query, '');
    if (!offset) return { products: [], total: 1, nextOffset: 10 };
    return { total: 1, products: [{ name: 'Tee', price: 55, variants: [
      {color: 'Black', size: 'M', available: true, quantity},
      {color: 'White', size: 'M', available: false, quantity: 8}
    ] }] };
  };
  for (const q of [4, 0]) {
    quantity = q;
    let calls = 0;
    await assist({ config:{storeUrl:'https://shop.example'}, message:'What sizes?', history: [{ role:'user',content:'Black tee' }], search,
      generate: async ({storeContext}) => {
        assert.deepEqual(storeContext.liveShelf.products[0].stock, q ? [['Black','M',4]] : []);
        return JSON.stringify({action:'reply', reply: calls++ ? 'Checked' : 'Ask the admin about stock'});
      } });
    assert.equal(calls, 2);
  }
});

test('explicit stock questions respect size, colour, budget and current stock without AI', async () => {
  const search = async () => ({ total: 3, products: [55,90,120].map((price,i)=>({
    name: 'Plain T-Shirt', price, variants: [{size:'M',color:'Black',quantity: i===1 ? 0 : 3,available:true}]
  })) });
  const result = await assist({message:'Do you have black T-shirts in medium under GHS 100?', config:{storeUrl:'https://shop.example'},search,generate:async()=>assert.fail('No AI needed')});
  assert.match(result.reply,/GHS 55/);
  assert.doesNotMatch(result.reply,/GHS 90|GHS 120/);
});

test('WhatsApp stock replies stay customer-ready even if a provider adds an internal note', async () => {
  const t = setup({}, async () => ({reply:'Yes, we have it.', adminNote:'Customer requested stock check.'}));
  await t.message('Do you have 230gsm?');
  assert.deepEqual(t.sent.map(x => x.body.text), ['Yes, we have it.']);
  await t.message('/copy');
  assert.equal(t.sent.at(-1).body.text, 'Yes, we have it.');
});
test('weight-specific question checks live stock and only asks for missing choices', async () => {
  const config = {storeUrl:'https://shop.example'};
  const search = async () => ({total:1,products:[{name:'230gsm PLAIN TSHIRT',price:55,variants:[{color:'White',size:'S',available:true,quantity:4}]}]});
  const result = await assist({config,search,message:'Please check stock for 230GSM plain t-shirt',generate:async()=>assert.fail('Already in catalogue')});
  assert.match(result.reply,/GHS 55/);
  assert.doesNotMatch(result.reply,/admin|merchant/i);
  let calls = 0;
  const follow = await assist({config,search,message:'Any white in small?',generate:async()=>JSON.stringify({action:'reply',reply:calls++ ? 'Yes, we have four left.' : 'Let me confirm from admin.'})});
  assert.equal(follow.reply,'Yes, we have four left.');
});

test('short stock follow-ups check quantity again without prompting for known details', async () => {
  const config = {storeUrl:'https://shop.example'};
  const history = [{role:'assistant',content:'We have the 230gsm plain tee. What colour and size?'}];
  for (const quantity of [4,2]) {
    const search = async () => ({total:1,products:[{name:'230gsm PLAIN TSHIRT',price:55,variants:[{color:'Black',size:'M',available:true,quantity}]}]});
    const {reply} = await assist({config,history,search,message:'Black medium please. Do you have 3?',generate:async()=>assert.fail('No AI needed')});
    assert.match(reply,quantity === 4 ? /all 3/ : /2 left/);
  }
});

test('paid order can skip confirmation SMS without a retry warning or duplicate save', async () => {
  const t = setup();
  await t.message('order');
  const nonce = t.current().pending.nonce;
  await t.click(`customer:${nonce}`);
  const buttons = t.sent.at(-1).body.reply_markup.inline_keyboard.flat();
  assert.ok(buttons.some(b => b.callback_data === 'silent:' + nonce));
  assert.ok(buttons.some(b => b.callback_data === 'sms:' + nonce));
  await t.click('silent:' + nonce);
  assert.equal(t.requests[0][2].sendSmsNow, false);
  assert.match(t.sent.at(-1).body.text, /#(?:<b>)?RD-1/);
  await t.click('sms:' + nonce);
  assert.equal(t.requests.length, 1);
});

test('retry of a saved town after a delivery question needs no model', async () => {
  const history = [{role:'assistant', content:'Where should we deliver to - which town or area?'},{role:'user',content:'Nsawam'}];
  const thread = {history, failedRequest: {history, message:'Nsawam'}};
  const t = setup({7:{activeThread:'a',conversations:{a:thread}}},async()=>assert.fail('No AI'), async (_, path) => {
    assert.equal(path, '/api/integrations/locations?query=Nsawam');
    return {locations:[{town:'Nsawam',region:'Eastern',deliveryMode:'outside-accra',source:'Map'}]};
  });
  await t.message('/retry');
  assert.match(t.sent.at(-1).body.text, /Nsawam, Eastern/);
  assert.equal(thread.failedRequest, undefined);
  assert.ok(thread.locationChoice);
});

test('retry contacts the provider immediately after access failure, even in the same process', async () => {
  const old = process.env;
  try {
    process.env = {AI_PROVIDER:'gemini', GEMINI_API_KEY:'test', AI_MODEL:'model'};
    let calls = 0;
    const args = {message:'hi',fetchImpl:async()=> ++calls === 1 ? Response.json({}, {status:403}) :
      Response.json({candidates:[{content:{parts:[{text:'Hi'}]}}]})};
    await assert.rejects(generateReply(args), {code:'AI_AUTH'});
    assert.equal(await generateReply(args),'Hi');
    assert.equal(calls,2);
  } finally { process.env = old; }
});

test('incomplete ModelFlare output gets one automatic retry before switching', async () => {
  let attempts = 0;
  const reply = await generateReply({message:'hi',systemPrompt:'JSON',env:{MODELFLARE_API_KEY:'test'},fetchImpl:async()=>Response.json({
    choices:[{message:{content:attempts++ ? '{"action":"reply","reply":"Hi"}' : '{}'}}]
  })});
  assert.equal(JSON.parse(reply).reply,'Hi');
  assert.equal(attempts,2);
});
