import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { hire, openAdmin, OWNER } from './support/admin-site.mjs';

/** Orders go to any step, any time, one or many, with the right text and the right record. */
const { db, browser, load, out } = await openAdmin();
const { getDbOrders, createDbOrderWithStock } = await load('catalog-db');
const { listOrders } = await load('admin-orders-db');
const { stepChoices, orderHref } = await load('order-steps');
const { ORDER_STATUSES } = await load('../types/product');
await getDbOrders();
await db.query(`UPDATE products SET variants = (SELECT jsonb_agg(v || '{"inventory": 500, "stockStatus": "in_stock"}') FROM jsonb_array_elements(variants) v) WHERE slug = 'sample-tee'`);
const owner = browser();
await owner.signIn(OWNER.email, OWNER.password);
const packer = browser({ ip: '10.4.0.1' });
await hire(owner, packer, { email: 'packer@example.test', name: 'Kofi Packer', permissions: ['orders_pack'] });
const seller = browser({ ip: '10.4.0.2' });
await hire(owner, seller, { email: 'seller@example.test', name: 'Abena Seller', permissions: ['orders_sell'] });
const maker = browser({ ip: '10.4.0.3' });
await hire(owner, maker, { email: 'maker@example.test', name: 'Efua Maker', permissions: ['products_add'] });

let count = 0;
const web = async (changes = {}) => {
  const item = { productId: 'sample-tee', productSlug: 'sample-tee', productName: 'Sample Heavy Tee', color: 'Black', size: 'S', sku: '', quantity: 1, unitPrice: 120, lineTotal: 120 };
  count += 1;
  return createDbOrderWithStock({
    productId: 'sample-tee', productName: 'Sample Heavy Tee', productSlug: 'sample-tee', selectedColor: 'Black', selectedSize: 'S', items: [item], totalQuantity: 1, subtotal: 120, serviceCharge: 0, price: 120,
    customerName: `Customer ${count}`, customerPhone: `024222${String(1000 + count)}`, customerEmail: 'web@example.test', shippingAddress: 'Here', shippingCity: 'Accra', paymentMethod: 'PAYSTACK', status: 'Pending', paymentStatus: 'paid',
    deliveryMethod: 'standard', paidAt: new Date().toISOString(), amountPaid: 120, paymentReference: `MOVE-${count}`, clientRequestId: `move-order-${count}`, ...changes
  }, [{ productSlug: 'sample-tee', color: 'Black', size: 'S', quantity: 1 }]);
};
const checkout = () => web({ paymentStatus: 'unpaid', status: 'Awaiting Payment', paidAt: undefined, amountPaid: undefined });
const row = async (id) => (await db.query('SELECT * FROM orders WHERE id = $1', [id])).rows[0];
const left = async () => (await db.query("SELECT variants FROM products WHERE slug = 'sample-tee'")).rows[0].variants[0].inventory;
const put = (person, orderId, status, more = {}) => person.post('admin/orders', { action: 'updateStatus', orderId, status, ...more });
const many = (person, orderIds, status, more = {}) => person.post('admin/orders', { action: 'updateMany', orderIds, status, ...more });
const desk = (person, id) => person.send('GET', 'admin/orders', { query: `?id=${id}` });
const texts = () => out.sms.splice(0).map((sms) => Object.values(sms).map(String).join(' '));

test('every step can follow every other one, forwards and backwards', async () => {
  const order = await web();
  assert.deepEqual(stepChoices().map((choice) => choice.status).sort(), [...ORDER_STATUSES].sort(), 'the list offers them all');
  for (const from of ORDER_STATUSES) for (const to of ORDER_STATUSES) {
    if (from === to) continue;
    assert.equal((await put(owner, order.id, from, { text: false })).status, 200, `to ${from}`);
    const moved = await put(owner, order.id, to, { text: false });
    assert.deepEqual([moved.status, (await row(order.id)).status], [200, to], `${from} > ${to}: ${moved.error ?? ''}`);
  }
  texts();
});

test('stock follows the order through any way it is moved, and never twice', async () => {
  const before = await left();
  const order = await web();
  for (const [to, held] of [['Cancelled', 0], ['Delivered', 1], ['Pending', 1], ['Cancelled', 0], ['Cancelled', 0], ['Shipped', 1]]) {
    await put(owner, order.id, to, { text: false });
    assert.equal(await left(), before - held, to);
  }
});

test('an unpaid checkout put in “To pack” gets its number, and shows there', async () => {
  const order = await checkout();
  assert.equal(order.orderNumber, undefined);
  const moved = await put(packer, order.id, 'Pending');
  assert.equal(moved.status, 200);
  assert.match(moved.order.orderNumber, /^RD-\d+$/);
  assert.equal(moved.order.status, 'Pending');
  assert.ok((await listOrders({ tab: 'pack' })).rows.some(({ id }) => id === order.id));
  assert.equal(orderHref({ id: order.id, number: moved.order.orderNumber }), `/admin/orders?q=${moved.order.orderNumber}`);
});

test('sending texts the customer once. It can be left out, and sent later', async () => {
  texts();
  const order = await web();
  const quiet = await put(packer, order.id, 'Shipped', { text: false });
  assert.deepEqual([quiet.smsSent, texts().length], [false, 0]);
  assert.equal((await listOrders({ q: order.orderNumber })).rows[0].textMissing, 'sent', 'the list says nobody was told');
  const later = await put(packer, order.id, 'Shipped');
  assert.deepEqual([later.smsSent, texts().length], [true, 1]);
  await put(packer, order.id, 'Processing');
  const again = await put(packer, order.id, 'Shipped');
  assert.deepEqual([again.smsSent, texts().length], [false, 0], 'nobody is told twice');
  assert.equal((await listOrders({ q: order.orderNumber })).rows[0].textMissing, null);
});

test('many at once: each moved, texted and written down like it was alone', async () => {
  const orders = await Promise.all([web(), web(), web({ customerPhone: 'none' }), web()]);
  await put(packer, orders[3].id, 'Shipped');
  texts();
  const answer = await many(packer, orders.map(({ id }) => id), 'Shipped');
  assert.equal(answer.status, 200);
  assert.deepEqual(answer.results.map(({ id, ok, smsSent }) => [id, ok, smsSent]), [[orders[0].id, true, true], [orders[1].id, true, true], [orders[2].id, true, false], [orders[3].id, true, false]]);
  assert.equal(texts().length, 2, 'one for each customer who can get it and has not');
  for (const { id } of orders) assert.equal((await row(id)).status, 'Shipped');
  const lines = (await db.query("SELECT target_id, actor_name, after->>'status' AS s FROM admin_activity WHERE action = 'order_status' AND target_id = ANY($1) ORDER BY id", [orders.map(({ id }) => String(id))])).rows;
  assert.equal(lines.length, 4);
  assert.ok(lines.every((line) => line.actor_name === 'Kofi Packer' && line.s === 'Sent'));
  assert.equal((await many(packer, orders.map(({ id }) => id), 'Delivered', { text: false })).results.filter(({ ok }) => ok).length, 4);
});

test('one that is gone never stops the others', async () => {
  const order = await web();
  const { results } = await many(owner, [order.id, 999999, order.id], 'Processing');
  assert.deepEqual(results.map(({ id, ok }) => [id, ok]), [[order.id, true], [999999, false]]);
  assert.equal((await many(owner, [], 'Processing')).status, 400);
  assert.equal((await many(owner, [order.id], 'Free')).status, 400);
  assert.equal((await many(owner, Array.from({ length: 11 }, (_, i) => i + 1), 'Processing')).status, 400);
});

test('only people who pack may move orders, and only trusted ones may cancel them', async () => {
  const order = await web();
  for (const person of [browser(), seller, maker]) assert.ok([401, 403].includes((await many(person, [order.id], 'Shipped')).status));
  assert.equal((await many(packer, [order.id], 'Cancelled')).status, 403);
  await put(owner, order.id, 'Cancelled');
  assert.equal((await many(packer, [order.id], 'Pending')).results[0].ok, false, 'bringing one back is cancelling too');
  assert.equal((await row(order.id)).status, 'Cancelled');
});

test('an order opens in the list with everything, and only for people who see orders', async () => {
  const order = await web();
  await put(packer, order.id, 'Processing');
  const open = await desk(packer, order.id);
  assert.equal(open.status, 200);
  assert.deepEqual([open.found.order.id, open.move.status, open.quick.next.status, open.history[0].who], [order.id, 'Processing', 'Shipped', 'Kofi Packer']);
  assert.deepEqual(open.may, { pack: true, money: false, remove: false, sell: false, edit: false });
  assert.deepEqual(open.texts, { confirmed: true, sent: true });
  assert.equal((await desk(maker, order.id)).status, 403);
  assert.equal((await desk(browser(), order.id)).status, 401);
  for (const id of ['', 'x', '0', '999999']) assert.equal((await desk(owner, id)).status, 404);
});

test('a chosen list on the page is never white on white', () => {
  const css = readFileSync(new URL('../src/app/admin/_ui/ui.module.css', import.meta.url), 'utf8');
  const plain = css.indexOf('select.chip {');
  const chosen = /select\.chipOn, select\.chipOn:hover \{[^}]*background-color: var\(--ink\)[^}]*color: var\(--panel\)/.exec(css);
  assert.ok(plain > 0 && chosen && chosen.index > plain, 'the chosen colours come after the plain ones, and are as strong');
  assert.match(readFileSync(new URL('../src/app/admin/_ui/admin.css', import.meta.url), 'utf8'), /\[data-admin\] :is\(option, optgroup\) \{ background-color: var\(--panel\); color: var\(--ink\); \}/);
});

// ── Approvals ─────────────────────────────────────────────────────

const { getApprovals } = await load('approvals');
const { getHome } = await load('admin-home');
const { saveNote, deleteNote, listNotes, ensureBotTables } = await load('bot-brain');
const everything = { id: 'owner', name: 'Main admin', isOwner: true, permissions: [], email: '', phone: '', tours: [] };
const todo = async (staff = everything) => Object.fromEntries((await getHome(staff)).todo.map((entry) => [entry.key, [entry.count, entry.href]]));
const product = (name) => ({
  name, price: 150, category: 'Tees', description: 'Soft inside', badge: null, cover: null, material: '', fit: '', details: [], care: [], wholesale: null,
  colours: [{ name: 'Black', hex: '#111111', photos: ['/assets/icons/redoxlogo.png'], sizes: [{ size: 'M', stock: 5 }, { size: 'L', stock: null }] }]
});

test('a worker’s product waits on Approvals with all there is to see, and is counted', async () => {
  const { id } = await maker.post('admin/products', product('Waiting Tee'));
  const { products } = await getApprovals(everything);
  assert.equal(products.length, 1);
  assert.deepEqual([products[0].id, products[0].name, products[0].price, products[0].by, products[0].asked], [id, 'Waiting Tee', 150, 'Efua Maker', null]);
  assert.deepEqual(products[0].colours, [{ name: 'Black', hex: '#111111', sizes: [{ size: 'M', stock: 5 }, { size: 'L', stock: null }] }]);
  assert.deepEqual((await todo()).approve, [1, '/admin/approvals']);
  // Sent back: it leaves the count and waits for its maker, with the reason.
  assert.equal((await maker.post('admin/products/[id]', { action: 'approve' }, { id })).status, 403, 'nobody approves their own');
  assert.equal((await owner.post('admin/products/[id]', { action: 'decline', reason: 'Too dark' }, { id })).status, 200);
  const back = await getApprovals(everything);
  assert.deepEqual([back.products.length, back.sentBack.map(({ name, by, reason }) => [name, by, reason])], [0, [['Waiting Tee', 'Efua Maker', 'Too dark']]]);
  assert.equal((await todo()).approve, undefined);
  // Fixed: back on top, with what was asked for.
  assert.equal((await maker.send('PATCH', 'admin/products/[id]', { id, body: { fields: product('Waiting Tee'), opened: [] } })).status, 200);
  assert.deepEqual((await getApprovals(everything)).products[0].asked, { by: 'Main admin', reason: 'Too dark' });
  assert.equal((await owner.post('admin/products/[id]', { action: 'approve' }, { id })).status, 200);
  const done = await getApprovals(everything);
  assert.deepEqual([done.products.length, done.sentBack.length, done.lately[0].what], [0, 0, 'Approved a product']);
});

test('a delivery price that went up waits for a yes, and is not counted as a rider problem too', async () => {
  const order = await web();
  const relay = { quotedPrice: 30, newPrice: 45, area: 'Osu', error: 'The price changed.', errorCode: 'express_price_changed' };
  await db.query("UPDATE orders SET relay = $2::jsonb, delivery_method = 'relay' WHERE id = $1", [order.id, JSON.stringify(relay)]);
  const { prices } = await getApprovals(everything);
  assert.deepEqual(prices.map(({ orderId, paid, price, area }) => [orderId, paid, price, area]), [[order.id, 30, 45, 'Osu']]);
  const now = await todo();
  assert.deepEqual([now.price, now.rider], [[1, '/admin/approvals'], undefined]);
  // A packer has no Approvals page: for them it leads to the order itself.
  const packing = { ...everything, id: 'p', isOwner: false, permissions: ['orders_pack', 'orders_view'] };
  assert.deepEqual((await todo(packing)).price, [1, '/admin/orders?date=problem']);
  await db.query("UPDATE orders SET status = 'Delivered' WHERE id = $1", [order.id]);
  assert.equal((await getApprovals(everything)).prices.length, 0);
});

test('Approvals stands alone: what the WhatsApp bot waits for stays on its own page, counted once', async () => {
  const alone = JSON.stringify(await getApprovals(everything));
  await ensureBotTables();
  const add = (kind, stage, status = 'open') => db.query("INSERT INTO bot_inbox (kind, status, stage, phone, title, created, updated) VALUES ($1, $3, $2, '0', $4, 1, 1)", [kind, stage, status, `${kind} ${stage}`]);
  await add('order', 'review'); await add('order', 'payment_claimed'); await add('order', 'awaiting_payment'); await add('attention', ''); await add('order', 'review', 'done');
  await db.query("INSERT INTO bot_knowledge (topic, content, source, created, updated) VALUES ('Opening hours', 'Nine to six', 'suggested', 1, 1)");
  assert.equal(JSON.stringify(await getApprovals(everything)), alone, 'nothing of the bot shows on Approvals');
  const now = await todo();
  assert.deepEqual([now.go, now.chats, now.learned], [[2, '/admin/chats'], [2, '/admin/chats'], [1, '/admin/chats?tab=learning']]);
  // Customer care answers the bot without having Approvals at all.
  const care = await todo({ ...everything, id: 'c', isOwner: false, permissions: ['chats'] });
  assert.deepEqual([care.go, care.chats, care.learned, care.approve], [now.go, now.chats, now.learned, undefined]);
  // And someone who only approves products hears nothing of the bot.
  const approver = await todo({ ...everything, id: 'a', isOwner: false, permissions: ['products_publish'] });
  assert.deepEqual([approver.go, approver.chats, approver.learned], [undefined, undefined, undefined]);
  const places = readFileSync(new URL('../src/app/admin/_ui/places.ts', import.meta.url), 'utf8');
  const countsOf = (href) => /counts: \[([^\]]*)\]/.exec(places.split('\n').find((line) => line.includes(`'${href}'`)))[1];
  assert.deepEqual([countsOf('/admin/approvals'), countsOf('/admin/chats')], ["'approve', 'price'", "'chats', 'go', 'learned'"]);
  const [note] = await listNotes();
  await saveNote({ id: note.id, topic: note.topic, content: note.content, pinned: note.pinned });
  assert.deepEqual([(await todo()).learned, (await listNotes())[0].source], [undefined, 'learned']);
  await deleteNote(note.id);
});

test('people see only what they may decide', async () => {
  await maker.post('admin/products', product('Another Tee'));
  const nobody = { ...everything, id: 'x', isOwner: false, permissions: ['orders_sell'] };
  const seen = await getApprovals(nobody);
  assert.deepEqual([seen.products, seen.prices, seen.sentBack, seen.lately].map((list) => list.length), [0, 0, 0, 0]);
  const { GROUPS, mayOpen } = await load('../app/admin/_ui/places').catch(() => ({}));
  if (GROUPS) assert.equal(mayOpen(nobody, GROUPS.flatMap((group) => group.places).find((place) => place.href === '/admin/approvals')), false);
});
