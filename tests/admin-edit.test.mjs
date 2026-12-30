import assert from 'node:assert/strict';
import test from 'node:test';
import { hire, openAdmin, OWNER } from './support/admin-site.mjs';

/** Changing an order that is already saved: who may, when, at what price, and what it does to the stock. */
const { db, browser, load } = await openAdmin();
const { listOrders } = await load('admin-orders-db');
const { getOrderDesk } = await load('admin-order-desk');
const { getDbOrders } = await load('catalog-db');
await getDbOrders();
await db.query(`UPDATE products SET variants = (SELECT jsonb_agg(CASE WHEN jsonb_typeof(v->'inventory') = 'number' THEN jsonb_set(jsonb_set(v, '{inventory}', '100'), '{stockStatus}', '"in_stock"') ELSE v END) FROM jsonb_array_elements(variants) v)`);
const owner = browser();
await owner.signIn(OWNER.email, OWNER.password);
const seller = browser({ ip: '10.4.0.1' });
await hire(owner, seller, { email: 'seller@example.test', name: 'Abena Seller', permissions: ['orders_sell'] });
const boss = { id: 'owner', name: 'Main admin', isOwner: true, permissions: [], email: '', phone: '', tours: [] };

let count = 0;
const tee = (quantity, size = 'S') => ({ productSlug: 'sample-tee', color: 'Black', size, quantity });
const make = async (changes = {}, who = owner) => (await who.post('admin/orders/create', {
  items: [tee(2)], customerName: 'Ama Test', customerPhone: '', customerEmail: '', shippingAddress: '', shippingCity: '', deliveryMode: 'pickup', deliveryMethod: 'standard',
  expectedDeliveryFee: 0, paidNow: true, paymentMethod: 'CASH', clientRequestId: `edit-number-${(count += 1)}`, ...changes
})).order;
const same = (order, changes = {}) => ({
  action: 'editOrder', orderId: order.id, customerName: order.customerName, customerPhone: order.customerPhone, customerEmail: order.customerEmail, shippingAddress: order.shippingAddress, shippingCity: order.shippingCity,
  items: order.items.map(({ productSlug, color, size, quantity }) => ({ productSlug, color, size, quantity })), extras: order.extras, discountType: 'amount', discountValue: order.discount, note: order.paymentNote ?? '', ...changes
});
const edit = (order, changes, who = owner) => who.post('admin/orders', same(order, changes));
const left = async (size = 'S') => (await db.query("SELECT v->>'inventory' AS n FROM products, jsonb_array_elements(variants) v WHERE slug = 'sample-tee' AND v->>'color' = 'Black' AND v->>'size' = $1", [size])).rows[0]?.n;
const price = (to) => db.query("UPDATE products SET price = $1 WHERE slug = 'sample-tee'", [to]);

test('a sale paid on the spot is Delivered at once, and can still be edited', async () => {
  const order = await make({}, seller);
  assert.equal(order.status, 'Delivered');
  for (const status of ['Delivered', 'Pending', 'Processing', 'Shipped', 'Cancelled']) {
    await db.query('UPDATE orders SET status = $2 WHERE id = $1', [order.id, status]);
    const desk = await getOrderDesk(boss, String(order.id));
    assert.deepEqual([desk.may.edit, desk.fixed], [true, null], status);
    assert.equal((await edit(order, { customerName: `In ${status}` })).status, 200, status);
  }
  const line = (await listOrders({ q: order.orderNumber })).rows[0];
  assert.deepEqual([line.editable, line.customer], [true, 'In Cancelled']);
});

test('only whoever recorded it, or someone trusted with payments, sees the button', async () => {
  const order = await make();
  const [row] = (await db.query("SELECT id FROM admin_members WHERE email = 'seller@example.test'")).rows;
  const abena = { ...boss, id: row.id, isOwner: false, permissions: ['orders_sell'] };
  assert.equal((await getOrderDesk(abena, String(order.id))).may.edit, false);
  assert.equal((await edit(order, { customerName: 'No' }, seller)).status, 403);
  assert.equal((await getOrderDesk(abena, String((await make({}, seller)).id))).may.edit, true);
});

test('website and refunded orders say why their items stay', async () => {
  const order = await make();
  await db.query("UPDATE orders SET source = 'web' WHERE id = $1", [order.id]);
  assert.match((await getOrderDesk(boss, String(order.id))).fixed, /website/);
  assert.equal((await edit(order)).status, 409);
  await db.query("UPDATE orders SET source = 'admin', payment_status = 'refunded' WHERE id = $1", [order.id]);
  assert.match((await getOrderDesk(boss, String(order.id))).fixed, /money went back/);
  assert.equal((await edit(order)).status, 409);
});

test('a new price in the shop does not change an order that is already made', async () => {
  const order = await make();
  try {
    await price(150);
    const named = await edit(order, { customerName: 'Right Name' });
    assert.deepEqual([named.status, named.order.price, named.order.customerName], [200, 240, 'Right Name']);
    const swapped = await edit(order, { items: [tee(1), tee(1, 'M')] });
    assert.deepEqual([swapped.status, swapped.order.price, swapped.order.totalQuantity], [200, 240, 2]);
    // One more of it is the same order, so the same price. A new sale pays today's.
    assert.equal((await edit(order, { items: [tee(3)], confirmAdditionalPaid: true })).order.price, 360);
    assert.equal((await make()).price, 300);
  } finally { await price(120); }
});

test('a bulk price still starts and stops with the number of pieces', async () => {
  const order = await make();
  try {
    await db.query("UPDATE products SET wholesale_min_quantity = 5, wholesale_price = 100 WHERE slug = 'sample-tee'");
    const many = await edit(order, { items: [tee(5)], confirmAdditionalPaid: true });
    assert.equal(many.order.price, 500);
    assert.equal((await edit(many.order, { items: [tee(4)] })).order.price, 480);
  } finally { await db.query("UPDATE products SET wholesale_min_quantity = NULL, wholesale_price = NULL WHERE slug = 'sample-tee'"); }
});

test('extra money on a paid order is asked for first, and less is kept in the books', async () => {
  const order = await make();
  assert.equal((await edit(order, { items: [tee(3)] })).status, 400);
  const more = await edit(order, { items: [tee(3)], confirmAdditionalPaid: true });
  assert.deepEqual([more.order.price, more.order.amountPaid], [360, 360]);
  const less = await edit(more.order, { items: [tee(1)], extras: [{ label: 'Printing', amount: 20 }], discountValue: 10, note: 'Front print' });
  assert.deepEqual([less.order.price, less.order.amountPaid, less.order.paymentNote], [130, 360, 'Front print']);
});

test('the pieces in stock follow the change, and a cancelled order takes none', async () => {
  const start = Number(await left());
  const order = await make();
  assert.equal(Number(await left()), start - 2);
  const swapped = await edit(order, { items: [tee(1)] });
  assert.equal(Number(await left()), start - 1);
  await owner.post('admin/orders', { action: 'cancel', orderId: order.id });
  assert.equal(Number(await left()), start);
  await edit(swapped.order, { items: [tee(3)], confirmAdditionalPaid: true });
  assert.equal(Number(await left()), start, 'cancelled, so nothing leaves the shelf');
  await owner.post('admin/orders', { action: 'updateStatus', orderId: order.id, status: 'Pending' });
  assert.equal(Number(await left()), start - 3, 'brought back, it takes what it holds now');
});

test('a name can be put right after the product left the shop, and an old number is not questioned', async () => {
  const order = await make({ items: [{ productSlug: 'sample-tee', color: 'Black', size: 'S', quantity: 1 }] });
  await db.query("UPDATE orders SET customer_phone = '+1 555 0100' WHERE id = $1", [order.id]);
  await db.query("UPDATE products SET slug = 'gone-tee', id = id WHERE slug = 'sample-tee'");
  try {
    const saved = await edit({ ...order, customerPhone: '+1 555 0100' }, { customerName: 'Right Name' });
    assert.deepEqual([saved.status, saved.order.customerName, saved.order.customerPhone, saved.order.price], [200, 'Right Name', '+1 555 0100', 120]);
    assert.equal((await edit(order, { customerPhone: '12345678' })).status, 400);
  } finally { await db.query("UPDATE products SET slug = 'sample-tee' WHERE slug = 'gone-tee'"); }
});
