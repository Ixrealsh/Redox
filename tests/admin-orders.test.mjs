import assert from 'node:assert/strict';
import test from 'node:test';
import { hire, openAdmin, OWNER } from './support/admin-site.mjs';
import { seedOrders } from './support/seed.mjs';

const { db, browser, load, out, settle } = await openAdmin();
const orders = await load('admin-orders-db');
const { getDbOrders, createDbOrderWithStock } = await load('catalog-db');
const { notifyOrderOnce } = await load('payment-service');
await getDbOrders();
// Plenty of shirts, so these tests are about orders and not about selling out.
await db.query(`UPDATE products SET variants = (SELECT jsonb_agg(CASE WHEN jsonb_typeof(v->'inventory') = 'number' THEN jsonb_set(jsonb_set(v, '{inventory}', '500'), '{stockStatus}', '"in_stock"') ELSE v END) FROM jsonb_array_elements(variants) v)`);
const owner = browser();
await owner.signIn(OWNER.email, OWNER.password);
const seller = browser({ ip: '10.1.0.1' });
await hire(owner, seller, { email: 'seller@example.test', name: 'Abena Seller', permissions: ['orders_sell'] });
const other = browser({ ip: '10.1.0.2' });
await hire(owner, other, { email: 'other@example.test', name: 'Yaw Other', permissions: ['orders_sell'] });
const packer = browser({ ip: '10.1.0.3' });
await hire(owner, packer, { email: 'packer@example.test', name: 'Kofi Packer', permissions: ['orders_pack'] });

let count = 0;
const sale = (changes = {}) => ({
  items: [{ productSlug: 'sample-tee', color: 'Black', size: 'S', quantity: 2 }], customerName: '', customerPhone: '', customerEmail: '', shippingAddress: '', shippingCity: '',
  deliveryMode: 'pickup', deliveryMethod: 'standard', expectedDeliveryFee: 0, paidNow: true, paymentMethod: 'CASH', clientRequestId: `sale-number-${(count += 1)}`, ...changes
});
const row = async (id) => (await db.query('SELECT * FROM orders WHERE id = $1', [id])).rows[0];
const left = async (slug = 'sample-tee', index = 0) => (await db.query('SELECT variants FROM products WHERE slug = $1', [slug])).rows[0].variants[index].inventory;
const act = (person, orderId, action, more = {}) => person.post('admin/orders', { orderId, action, ...more });
const last = async () => (await db.query('SELECT * FROM admin_activity ORDER BY id DESC LIMIT 1')).rows[0];
/** A paid website order, the way checkout and Paystack leave it. */
const web = async (changes = {}) => {
  const item = { productId: 'sample-tee', productSlug: 'sample-tee', productName: 'Sample Heavy Tee', color: 'Black', size: 'S', sku: '', quantity: 1, unitPrice: 120, lineTotal: 120 };
  return createDbOrderWithStock({
    productId: 'sample-tee', productName: 'Sample Heavy Tee', productSlug: 'sample-tee', selectedColor: 'Black', selectedSize: 'S', items: [item], totalQuantity: 1, subtotal: 120, serviceCharge: 0, price: 120,
    customerName: 'Web Customer', customerPhone: '0242222222', customerEmail: 'web@example.test', shippingAddress: 'Here', shippingCity: 'Accra', paymentMethod: 'PAYSTACK', status: 'Pending', paymentStatus: 'paid',
    paidAt: new Date().toISOString(), amountPaid: 120, paymentReference: `WEB-${(count += 1)}`, clientRequestId: `web-order-${count}`, ...changes
  }, [{ productSlug: 'sample-tee', color: 'Black', size: 'S', quantity: 1 }]);
};

test('a sale carries the name of whoever recorded it and took the money', async () => {
  const before = await left();
  const { order, status } = await seller.post('admin/orders/create', sale());
  assert.equal(status, 200);
  const saved = await row(order.id);
  assert.deepEqual([saved.created_by_name, saved.paid_by_name, saved.status, await left()], ['Abena Seller', 'Abena Seller', 'Delivered', before - 2]);
  const entry = await last();
  assert.deepEqual([entry.action, entry.actor_name, entry.after], ['order_created', 'Abena Seller', { total: 240, method: 'Cash' }]);
  const found = await orders.getAdminOrder(order.id);
  assert.deepEqual([found.by.name, found.paidBy], ['Abena Seller', 'Abena Seller']);
});

test('pressing save twice makes one order', async () => {
  const same = sale();
  const [one, two] = await Promise.all([seller.post('admin/orders/create', same), seller.post('admin/orders/create', same)]);
  assert.equal(one.order.id, two.order.id);
  assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM admin_activity WHERE action = 'order_created' AND target_id = $1", [String(one.order.id)])).rows[0].n, 1);
});

test('website orders say the customer made them, and old ones say nothing was recorded', async () => {
  const order = await web();
  assert.equal((await orders.getAdminOrder(order.id)).by.name, 'Customer, on the website');
  await db.query("UPDATE orders SET source = 'admin' WHERE id = $1", [order.id]);
  assert.equal((await orders.getAdminOrder(order.id)).by.name, 'Not recorded');
  await db.query("UPDATE orders SET client_request_id = 'wa-order-9' WHERE id = $1", [order.id]);
  assert.equal((await orders.getAdminOrder(order.id)).by.name, 'WhatsApp bot');
});

test('only the seller, or someone trusted with payments, can change a recorded sale', async () => {
  const { order } = await seller.post('admin/orders/create', sale());
  const change = { ...sale({ items: [{ productSlug: 'sample-tee', color: 'Black', size: 'S', quantity: 1 }] }), customerName: 'Fixed Name' };
  assert.equal((await act(other, order.id, 'editOrder', change)).status, 403);
  assert.equal((await act(seller, order.id, 'editOrder', change)).status, 200);
  const entry = await last();
  assert.equal(entry.action, 'order_edited');
  assert.deepEqual([entry.before.total, entry.after.total, entry.after.customerName], [240, 120, 'Fixed Name']);
});

test('packing moves an order on, step by step, with a name on each', async () => {
  const order = await web();
  assert.equal((await act(seller, order.id, 'updateStatus', { status: 'Processing' })).status, 403);
  for (const status of ['Processing', 'Shipped', 'Delivered']) assert.equal((await act(packer, order.id, 'updateStatus', { status })).status, 200);
  const { rows } = await db.query("SELECT actor_name, before->>'status' AS a, after->>'status' AS b FROM admin_activity WHERE kind = 'order' AND target_id = $1 ORDER BY id", [String(order.id)]);
  assert.deepEqual(rows.map((entry) => `${entry.actor_name}: ${entry.a} > ${entry.b}`), ['Kofi Packer: To pack > Packing', 'Kofi Packer: Packing > Sent', 'Kofi Packer: Sent > Delivered']);
  assert.equal((await act(packer, order.id, 'updateStatus', { status: 'Cancelled' })).status, 403, 'packing is not cancelling');
  assert.equal((await act(packer, order.id, 'updateStatus', { status: 'Free' })).status, 400);
});

test('cancelling puts the pieces back once, and bringing the order back takes them out again', async () => {
  const before = await left();
  const order = await web();
  assert.equal(await left(), before - 1);
  assert.equal((await act(owner, order.id, 'cancel')).status, 200);
  assert.equal(await left(), before);
  await act(owner, order.id, 'cancel');
  assert.equal(await left(), before, 'cancelling twice returns nothing twice');
  await act(owner, order.id, 'updateStatus', { status: 'Pending' });
  assert.equal(await left(), before - 1);
});

test('marking paid needs its own switch, keeps the name, and can be taken back', async () => {
  out.sms.length = 0;
  const order = await web({ paymentStatus: 'unpaid', status: 'Awaiting Payment', paidAt: undefined, amountPaid: undefined });
  assert.equal(order.orderNumber, undefined);
  assert.equal((await act(packer, order.id, 'markPaid')).status, 403);
  await act(owner, order.id, 'markPaid', { channel: 'mobile_money', amountPaid: 120, note: 'From 024' });
  const paid = await row(order.id);
  assert.deepEqual([paid.payment_status, paid.status, paid.paid_by_name, paid.order_number > 0], ['paid', 'Pending', 'Main admin', true]);
  assert.deepEqual((await last()).after, { note: 'From 024', amount: 120, method: 'Mobile money' });
  assert.equal(out.sms.length, 0, 'no text goes out unless it was asked for');
  await act(owner, order.id, 'markUnpaid');
  assert.deepEqual([(await row(order.id)).payment_status, (await row(order.id)).paid_by_name], ['unpaid', null]);
});

test('a removed order comes back exactly as it was', async () => {
  const order = await web();
  const before = await row(order.id);
  assert.equal((await packer.send('DELETE', 'admin/orders', { query: `?orderId=${order.id}` })).status, 403);
  const { activityId } = await owner.send('DELETE', 'admin/orders', { query: `?orderId=${order.id}` });
  assert.equal(await row(order.id), undefined);
  assert.equal((await packer.post('admin/activity/[id]', undefined, { id: activityId })).status, 403);
  assert.equal((await owner.post('admin/activity/[id]', undefined, { id: activityId })).status, 200);
  assert.deepEqual(await row(order.id), before);
  assert.equal((await owner.post('admin/activity/[id]', undefined, { id: activityId })).status, 409);
});

test('an order with a MoMo request can’t be marked paid by hand or removed', async () => {
  const order = await web({ source: 'admin', paymentStatus: 'unpaid', status: 'Awaiting Payment', paidAt: undefined, amountPaid: undefined, paymentReference: 'RDX-IP-abc' });
  assert.equal((await act(owner, order.id, 'markPaid')).status, 409);
  assert.equal((await owner.send('DELETE', 'admin/orders', { query: `?orderId=${order.id}` })).status, 409);
});

test('texts obey the switches: off means none, the limit holds, and the team hears once', async () => {
  const settle1 = async (changes) => { out.sms.length = 0; await owner.send('PATCH', 'admin/settings', { body: changes }); const order = await web(); await notifyOrderOnce(order); await notifyOrderOnce(order); return { order, sent: out.sms.map((sms) => sms.To) }; };
  assert.deepEqual((await settle1({})).sent.sort(), ['233240000099', '233242222222'], 'as before: the customer and the main admin, once each');
  assert.deepEqual((await settle1({ smsTeam: 'off' })).sent, ['233242222222']);
  const quiet = await settle1({ smsConfirmed: false });
  assert.deepEqual(quiet.sent, []);
  assert.deepEqual([(await row(quiet.order.id)).sms_sent, (await row(quiet.order.id)).sms_deferred], [false, true], 'not marked as sent, and not tried again');
  const refused = await act(owner, quiet.order.id, 'resendSms');
  assert.deepEqual([refused.status, out.sms.length], [409, 0]);
  assert.match(refused.error, /switched off/);

  const { sent } = await settle1({ smsConfirmed: true, smsTeam: 'team' });
  assert.ok(sent.includes('233241234567') && sent.includes('233240000099'), 'the team’s own numbers, when chosen');
  assert.ok(out.sms.filter((sms) => sms.To !== '233242222222').every((sms) => sms.Content.length <= 160), 'the shop’s own text is one credit');

  const used = (await db.query('SELECT SUM(credits)::int AS n FROM sms_log WHERE ok')).rows[0].n;
  const limited = await settle1({ smsTeam: 'off', smsDailyLimit: used });
  assert.deepEqual([limited.sent, (await row(limited.order.id)).sms_attempts, (await row(limited.order.id)).sms_deferred], [[], 0, false], 'it keeps all its tries for tomorrow');
  assert.deepEqual((await settle1({ smsMaster: false, smsDailyLimit: 0, smsTeam: 'team' })).sent, [], 'the one switch stops everything');
  await owner.send('PATCH', 'admin/settings', { body: { smsMaster: true, smsSent: false, smsTeam: 'off' } });
  out.sms.length = 0;
  const order = await web();
  assert.equal((await act(packer, order.id, 'updateStatus', { status: 'Shipped' })).smsFailed, false);
  assert.equal(out.sms.length, 0);
});

test('a text to many people reaches each of them once, whatever happens in between', async () => {
  await owner.send('PATCH', 'admin/settings', { body: { smsMaster: true, smsDailyLimit: 0 } });
  out.sms.length = 0;
  const numbers = Array.from({ length: 40 }, (_, i) => `02411111${String(i).padStart(2, '0')}`).join('\n');
  const start = { action: 'start', id: 'campaign-0001', message: 'Hi {name}, new tees are in.', audience: 'none', numbers: `${numbers}\n0241111100\nAma 0242222299` };
  assert.equal((await seller.post('admin/sms', start)).status, 403);
  const begun = await owner.post('admin/sms', start);
  assert.deepEqual([begun.total, begun.credits], [41, 41], 'the number typed twice counts once');
  await owner.post('admin/sms', { ...start, again: true });
  // Two tabs pressing on at the same time.
  await Promise.all([1, 2, 3].map(() => owner.post('admin/sms', { action: 'next', id: start.id })));
  const end = await owner.post('admin/sms', { action: 'next', id: start.id });
  assert.deepEqual([end.sent, end.waiting, out.sms.length, new Set(out.sms.map((sms) => sms.To)).size], [41, 0, 41, 41]);
  assert.equal(out.sms.find((sms) => sms.To === '233242222299').Content, 'Hi Ama, new tees are in.');
  assert.equal((await owner.post('admin/sms', { ...start, id: 'campaign-0002' })).again, true, 'the same words again need a yes');

  await owner.send('PATCH', 'admin/settings', { body: { smsDailyLimit: 1 } });
  assert.equal((await owner.post('admin/sms', { ...start, id: 'campaign-0003', message: 'Other words' })).status, 409, 'more than the day allows is refused before the first one goes');
});

test('alerts go to the phones the main admin chose, locked for that phone', async () => {
  const crypto = await import('node:crypto');
  const phone = crypto.createECDH('prime256v1');
  const keys = { p256dh: phone.generateKeys().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') };
  const on = (person, name, changes = {}) => person.post('admin/alerts', { action: 'on', endpoint: `https://fcm.googleapis.com/fcm/send/${name}`, ...keys, ...changes });
  for (const endpoint of ['http://fcm.googleapis.com/x', 'https://127.0.0.1/x', 'https://fcm.googleapis.com.evil.example/x', 'https://user@fcm.googleapis.com/x']) assert.equal((await on(owner, 'x', { endpoint })).status, 400, endpoint);
  assert.equal((await on(owner, 'owner')).status, 200);
  assert.equal((await on(packer, 'packer')).status, 200);
  const reach = async (alertPaid) => { await owner.send('PATCH', 'admin/settings', { body: { alertPaid, smsMaster: false } }); await settle(); out.push.length = 0; await notifyOrderOnce(await web()); await settle(); return out.push.map((push) => push.url.split('/').pop()).sort(); };
  assert.deepEqual(await reach('owner'), ['owner']);
  assert.deepEqual(await reach('off'), []);
  assert.deepEqual(await reach('team'), ['owner', 'packer']);

  // Opened the way a phone does it (RFC 8291).
  const box = Buffer.from(out.push[0].body);
  const [salt, theirs, locked] = [box.subarray(0, 16), box.subarray(21, 86), box.subarray(86)];
  const hkdf = (key, saltKey, info, length) => Buffer.from(crypto.hkdfSync('sha256', key, saltKey, info, length));
  const input = hkdf(phone.computeSecret(theirs), Buffer.from(keys.auth, 'base64url'), Buffer.concat([Buffer.from('WebPush: info\0'), phone.getPublicKey(), theirs]), 32);
  const open = crypto.createDecipheriv('aes-128-gcm', hkdf(input, salt, 'Content-Encoding: aes128gcm\0', 16), hkdf(input, salt, 'Content-Encoding: nonce\0', 12));
  open.setAuthTag(locked.subarray(-16));
  const text = Buffer.concat([open.update(locked.subarray(0, -16)), open.final()]);
  assert.equal(text.at(-1), 2);
  const alert = JSON.parse(text.subarray(0, -1));
  assert.match(alert.title, /^New paid order RD-\d+$/);
  assert.match(alert.url, /^\/admin\/orders\/\d+$/);
});

test('the list finds orders by number, any way of writing a phone, name and product, and its counts add up', async () => {
  await seedOrders(db, 120);
  const all = await orders.listOrders({});
  const { rows: [{ n }] } = await db.query('SELECT COUNT(*)::int AS n FROM orders WHERE order_number IS NOT NULL');
  assert.deepEqual([all.total, all.rows.length, all.counts.pack + all.counts.packing + all.counts.sent + all.counts.done + all.counts.cancelled], [n, 40, n]);
  const { rows: [some] } = await db.query("SELECT * FROM orders WHERE customer_phone = '0240000007' AND order_number IS NOT NULL LIMIT 1");
  assert.equal((await orders.listOrders({ q: `#rd ${some.order_number}` })).rows[0].id, some.id);
  for (const q of ['+233 24 000 0007', '024 000 0007', '240000007']) assert.ok((await orders.listOrders({ q })).rows.some((line) => line.id === some.id), q);
  assert.ok((await orders.listOrders({ q: 'hoodie sample' })).total > 0);
  assert.equal((await orders.listOrders({ q: "%'; DROP TABLE orders; --" })).total, 0);
  assert.equal((await orders.listOrders({ sort: 'id; DROP TABLE orders', from: 'x', paid: 'x', tab: 'x', page: -4 })).page, 1);
  const mine = await orders.listOrders({ who: (await db.query("SELECT id FROM admin_members WHERE name = 'Abena Seller'")).rows[0].id });
  assert.ok(mine.total >= 2 && mine.rows.every((line) => line.by.name === 'Abena Seller'));
});

test('the report counts each person’s real work', async () => {
  const report = await orders.getReport('today');
  const person = (name) => report.workers.find((entry) => entry.name === name);
  assert.ok(person('Abena Seller').sales >= 3);
  assert.deepEqual([person('Kofi Packer').sales, person('Kofi Packer').packed, person('Kofi Packer').sent], [0, 1, 2]);
  const { rows: [{ sold }] } = await db.query("SELECT SUM(COALESCE(amount_paid, price))::float AS sold FROM orders WHERE payment_status = 'paid' AND COALESCE(paid_at, created_at) >= date_trunc('day', NOW())");
  assert.equal(report.sold, sold);
});
