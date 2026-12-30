import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { hire, openAdmin, OWNER } from './support/admin-site.mjs';

const { db, browser, load } = await openAdmin();
const orders = await load('admin-orders-db');
const { getHome } = await load('admin-home');
const { getDbOrders, createDbOrderWithStock } = await load('catalog-db');
const { buildSlipsHtml } = await load('order-slip');
const { TOURS, tourFor } = await load('tours');
const { runningLow, bestFirst, soldKey } = await load('stock-watch');
await getDbOrders();

const owner = browser();
await owner.signIn(OWNER.email, OWNER.password);
const people = {};
for (const [key, name, permissions] of [['kofi', 'Kofi Packer', ['orders_pack']], ['esi', 'Esi Packer', ['orders_pack']], ['abena', 'Abena Seller', ['orders_sell']], ['efua', 'Efua Maker', ['products_add']], ['kojo', 'Kojo Editor', ['products_edit']]]) {
  people[key] = browser({ ip: `10.2.0.${Object.keys(people).length + 1}` });
  await hire(owner, people[key], { email: `${key}@example.test`, name, permissions });
}
const { kofi, esi, abena, efua, kojo } = people;

let count = 0;
/** A paid website order, waiting to be packed. */
const web = (changes = {}) => {
  const item = { productId: 'sample-tee', productSlug: 'sample-tee', productName: 'Sample Heavy Tee', color: 'Black', size: 'S', sku: '', quantity: 1, unitPrice: 120, lineTotal: 120 };
  count += 1;
  return createDbOrderWithStock({
    productId: 'sample-tee', productName: 'Sample Heavy Tee', productSlug: 'sample-tee', selectedColor: 'Black', selectedSize: 'S', items: [item], totalQuantity: 1, subtotal: 120, serviceCharge: 0, price: 120,
    customerName: `Customer ${count}`, customerPhone: '0242222222', customerEmail: 'web@example.test', shippingAddress: 'Here', shippingCity: 'Accra', paymentMethod: 'PAYSTACK', status: 'Pending', paymentStatus: 'paid',
    paidAt: new Date().toISOString(), amountPaid: 120, paymentReference: `QUICK-${count}`, clientRequestId: `quick-order-${count}`, ...changes
  }, [{ productSlug: 'sample-tee', color: 'Black', size: 'S', quantity: 1 }]);
};
const make = async (changes) => { const order = await web(changes); assert.ok(order?.id, JSON.stringify(order)); return order; };
await db.query(`UPDATE products SET variants = (SELECT jsonb_agg(v || '{"inventory": 500, "stockStatus": "in_stock"}') FROM jsonb_array_elements(variants) v) WHERE slug = 'sample-tee'`);
const status = async (id) => (await db.query('SELECT status FROM orders WHERE id = $1', [id])).rows[0].status;
const print = (person, ids, start = false) => person.post('admin/orders', { action: 'print', orderIds: ids, start });
const lines = async (id) => (await db.query("SELECT actor_name, before, after FROM admin_activity WHERE kind = 'order' AND target_id = $1 AND action = 'order_status' ORDER BY id", [String(id)])).rows;

test('printing a waiting order starts its packing, once, with the packer’s name', async () => {
  const order = await make();
  const first = await print(kofi, [order.id], true);
  assert.deepEqual([first.status, first.started, first.orders.length, first.orders[0].orderNumber], [200, [order.id], 1, order.orderNumber]);
  assert.equal(first.message, `${order.orderNumber} is being packed.`);
  assert.equal(await status(order.id), 'Processing');
  // Again, on purpose: the same slip, and nothing else moves.
  const again = await print(kofi, [order.id]);
  assert.deepEqual([again.status, again.started, again.orders.length], [200, [], 1]);
  assert.deepEqual(await lines(order.id), [{ actor_name: 'Kofi Packer', before: { status: 'To pack' }, after: { status: 'Packing' } }]);
  const row = (await orders.listOrders({ tab: 'packing' })).rows.find(({ id }) => id === order.id);
  assert.deepEqual([row.packer, row.quick.next.short], ['Kofi Packer', 'Mark sent']);
});

test('two people pressing Print at the same moment can’t both take the order', async () => {
  const order = await make();
  const answers = await Promise.all([print(kofi, [order.id], true), print(esi, [order.id], true)]);
  assert.deepEqual(answers.map((answer) => answer.status).sort(), [200, 409]);
  assert.equal((await lines(order.id)).length, 1);
  const winner = (await lines(order.id))[0].actor_name;
  // Whoever comes later is told who has it.
  const late = await print(esi, [order.id], true);
  assert.equal(late.status, 409);
  assert.match(late.error, new RegExp(`${winner} already started packing ${order.orderNumber}`));
});

test('printing them all leaves out what someone else has started', async () => {
  const [a, b, c] = [await make(), await make(), await make()];
  await print(esi, [b.id], true);
  const all = await print(kofi, [a.id, b.id, c.id], true);
  assert.deepEqual([all.started, all.orders.map(({ id }) => id)], [[a.id, c.id], [a.id, c.id]]);
  assert.match(all.message, /^2 orders are being packed\. 1 left out: someone already started it\.$/);
  const html = buildSlipsHtml(all.orders, 'http://x');
  assert.equal(html.split('class="sheet"').length - 1, 2);
  assert.ok(html.includes(`#${a.orderNumber}`) && html.includes(`#${c.orderNumber}`));
  assert.match(html, /break-before: page/);
  assert.ok(!buildSlipsHtml([all.orders[0]], 'http://x').includes('break-before'), 'one slip prints exactly as it always has');
});

test('a slip prints for whoever sees orders, but only packers start the packing', async () => {
  const order = await make();
  const slip = await print(abena, [order.id], true);
  assert.deepEqual([slip.status, slip.started, slip.orders.length, await status(order.id)], [200, [], 1, 'Pending']);
  assert.equal((await print(efua, [order.id])).status, 403);
  assert.equal((await print(browser(), [order.id])).status, 401);
  for (const ids of [[], ['x'], [-1], undefined]) assert.equal((await print(kofi, ids)).status, 400);
  assert.equal((await print(kofi, [987654])).status, 404);
  // A checkout nobody paid for has no number, so there is no slip.
  const unpaid = await make({ paymentStatus: 'unpaid', paidAt: undefined, amountPaid: undefined });
  assert.equal((await print(kofi, [unpaid.id])).status, 404);
  assert.equal(await status(unpaid.id), 'Pending');
});

test('a button on an old screen never moves an order someone else already moved', async () => {
  const order = await make();
  const move = (person, from, to) => person.post('admin/orders', { action: 'updateStatus', orderId: order.id, from, status: to });
  await print(kofi, [order.id], true);
  assert.equal((await move(kofi, 'Processing', 'Shipped')).status, 200);
  const late = await move(esi, 'Processing', 'Shipped');
  assert.deepEqual([late.status, late.moved], [409, true]);
  assert.match(late.error, /already moved\. It is now: Sent/);
  // Undo, straight after.
  assert.equal((await move(kofi, 'Shipped', 'Processing')).status, 200);
  assert.equal(await status(order.id), 'Processing');
});

test('the oldest paid order is first to pack, and an open order names the next one', async () => {
  const [old, young] = [await make(), await make()];
  await db.query("UPDATE orders SET created_at = NOW() - INTERVAL '2 days' WHERE id = $1", [old.id]);
  const waiting = (await orders.listOrders({ tab: 'pack' })).rows;
  assert.equal(waiting[0].id, old.id);
  assert.deepEqual([waiting[0].quick.next.action, waiting[0].quick.next.short], ['print', 'Print slip']);
  assert.notEqual((await orders.listOrders({ tab: 'pack', sort: 'newest' })).rows[0].id, old.id);
  const { upNext } = await orders.getAdminOrder(young.id);
  assert.deepEqual([upNext.id, upNext.number, upNext.waiting], [old.id, old.orderNumber, waiting.length - 1]);
  // The search box can print it too.
  const found = await kofi.send('GET', 'admin/search', { query: `?q=${old.orderNumber}` });
  assert.equal(found.orders[0].quick.next.action, 'print');
});

test('stock changes from the list touch only the sizes that were typed', async () => {
  const [{ id, variants, price }] = (await db.query("SELECT * FROM products WHERE slug = 'sample-cap'")).rows;
  const { color, size } = variants[0];
  const change = (person, sizes) => person.send('POST', 'admin/products/[id]', { id, body: { action: 'stock', sizes } });
  assert.equal((await change(kojo, [{ color, size, stock: 25 }])).status, 200);
  const after = (await db.query('SELECT * FROM products WHERE id = $1', [id])).rows[0];
  assert.deepEqual([after.variants[0].inventory, after.variants[0].stockStatus, after.variants.slice(1), Number(after.price), after.updated_by_name], [25, 'in_stock', variants.slice(1), Number(price), 'Kojo Editor']);
  await change(kojo, [{ color, size, stock: 0 }]);
  assert.equal((await db.query('SELECT variants FROM products WHERE id = $1', [id])).rows[0].variants[0].stockStatus, 'out_of_stock');
  await change(kojo, [{ color, size, stock: null }]);
  const [last] = (await db.query("SELECT * FROM admin_activity WHERE kind = 'product' AND target_id = $1 ORDER BY id DESC LIMIT 1", [id])).rows;
  assert.deepEqual([last.action, last.actor_name, Object.keys(last.after)], ['product_edited', 'Kojo Editor', ['variants']]);
  // It can be put back like any other change.
  assert.equal((await owner.send('POST', 'admin/activity/[id]', { id: String(last.id) })).status, 200);
  assert.equal((await db.query('SELECT variants FROM products WHERE id = $1', [id])).rows[0].variants[0].inventory, 0);
  for (const stock of [-1, 1.5, '4', 1e9]) assert.equal((await change(kojo, [{ color, size, stock }])).status, 400, String(stock));
  assert.equal((await change(efua, [{ color, size, stock: 5 }])).status, 403);
  assert.equal((await change(browser(), [{ color, size, stock: 5 }])).status, 401);
});

test('a phone number brings back the customer’s name, for people who sell', async () => {
  await make({ customerName: 'Ama Example', customerPhone: '024 555 0001', customerEmail: 'ama@example.test' });
  await make({ customerName: 'Walk-in customer', customerPhone: '+233245550001', customerEmail: '' });
  const ask = (person, phone) => person.post('admin/customers', { phone });
  assert.deepEqual((await ask(abena, '0245550001')).customer, { name: 'Ama Example', email: 'ama@example.test', orders: 2 });
  assert.equal((await ask(abena, '0245559999')).customer, null);
  assert.equal((await ask(abena, '024')).customer, null);
  assert.equal((await ask(efua, '0245550001')).status, 403);
  assert.equal((await ask(browser(), '0245550001')).status, 401);
});

test('running low is judged by how fast a size sells', () => {
  const size = (name, inventory) => ({ id: name, sku: name, color: 'Black', size: name, inventory, stockStatus: 'in_stock' });
  const product = { slug: 'tee', variants: [size('S', 3), size('M', 9), size('L', 9), size('XL', null)] };
  const sold = new Map([[soldKey('tee', 'Black', 'M'), { week: 12, month: 30 }], [soldKey('tee', 'Black', 'L'), { week: 1, month: 2 }], [soldKey('tee', 'Black', 'XL'), { week: 50, month: 90 }]]);
  // 9 left is plenty when one goes a week, and not when twelve do. What nobody counts can't run low.
  assert.deepEqual(runningLow(product, sold).map((entry) => `${entry.size}:${entry.left}`), ['M:9', 'S:3']);
  const shelf = [{ slug: 'new' }, { slug: 'gone' }, { slug: 'tee' }, { slug: 'plain' }].map((entry) => ({ ...entry, variants: [] }));
  assert.deepEqual(bestFirst(shelf, new Map([...sold, [soldKey('gone', 'Red', 'M'), { week: 99, month: 99 }]]), ({ slug }) => slug === 'gone').map(({ slug }) => slug), ['tee', 'new', 'plain', 'gone']);
});

test('what was really sold counts, and Home uses it', async () => {
  const before = (await orders.soldLately()).get(soldKey('sample-tee', 'Black', 'S'));
  assert.ok(before.week >= 8 && before.month >= before.week);
  const order = await make();
  await db.query("UPDATE orders SET created_at = NOW() - INTERVAL '20 days' WHERE id = $1", [order.id]);
  const after = (await orders.soldLately()).get(soldKey('sample-tee', 'Black', 'S'));
  assert.deepEqual([after.week, after.month], [before.week, before.month + 1]);
  const lowCount = async () => (await getHome({ id: 'owner', name: 'x', isOwner: true, permissions: [], tours: [] })).todo.find(({ key }) => key === 'low')?.count ?? 0;
  const start = await lowCount();
  await db.query(`UPDATE products SET variants = (SELECT jsonb_agg(CASE WHEN v->>'color' = 'Black' AND v->>'size' = 'S' THEN v || '{"inventory": 6}' ELSE v END) FROM jsonb_array_elements(variants) v) WHERE slug = 'sample-tee'`);
  assert.equal(await lowCount(), start + 1, 'six left is low for a size that sells more than six a week');
});

test('a finished tour is remembered for the person, on every phone', async () => {
  const done = (tour, person = kofi) => person.send('PATCH', 'admin/me', { body: { action: 'tour', tour } });
  assert.equal((await done('orders')).status, 200);
  await done('orders');
  await done('all');
  for (const bad of ['nothing', '', null, 'constructor', { a: 1 }]) assert.equal((await done(bad)).status, 400, String(bad));
  assert.equal((await done('orders', browser())).status, 401);
  assert.deepEqual((await db.query("SELECT tours FROM admin_members WHERE email = 'kofi@example.test'")).rows[0].tours, ['orders', 'all']);
  assert.deepEqual((await db.query("SELECT tours FROM admin_members WHERE email = 'esi@example.test'")).rows[0].tours, []);
});

test('every tour belongs to a page, and every stop points at something real', () => {
  assert.deepEqual(['/admin', '/admin/orders', '/admin/orders/12', '/admin/orders/new', '/admin/products/new', '/admin/products/prod-1', '/admin/nowhere', '/admin/orders/1/2'].map(tourFor), ['home', 'orders', 'order', 'sale', 'product', 'product', null, null]);
  const files = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? files(join(dir, entry.name)) : entry.name.endsWith('.tsx') ? [readFileSync(join(dir, entry.name), 'utf8')] : []));
  const code = files('src/app/admin').join('\n');
  for (const [key, tour] of Object.entries(TOURS)) {
    assert.ok(tour.stops.length <= 5, `${key} stays short`);
    for (const stop of tour.stops) {
      assert.match(code, new RegExp(`tour=(?:"${stop.at}"|\\{[^}]*'${stop.at}')`), `${key}: ${stop.at}`);
      assert.ok(stop.text.length <= 110 && stop.title.length <= 30, `${key}: ${stop.at} stays short`);
    }
  }
});
