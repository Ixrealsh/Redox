import assert from 'node:assert/strict';
import test from 'node:test';
import { hire, openAdmin, OWNER } from './support/admin-site.mjs';

/** Discounts: what they take off, who gets them, and that nobody is charged anything but what they saw. */
process.env.NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY = 'pk_test_nothing';
const { db, browser, load } = await openAdmin();
const { applyRule, discountLabel, discountProblem, discountState, discountWords, emptyDiscount, nudgeWords } = await load('discounts');
const { getDbOrders } = await load('catalog-db');
const { listActivity } = await load('activity-db');
await getDbOrders();
await db.query(`UPDATE products SET variants = (SELECT jsonb_agg(v || '{"inventory": 500, "stockStatus": "in_stock"}') FROM jsonb_array_elements(variants) v)`);
const owner = browser();
await owner.signIn(OWNER.email, OWNER.password);

const rule = (changes = {}) => ({ ...emptyDiscount().rule, ...changes });
const fields = (name, ruleChanges = {}, more = {}) => ({ ...emptyDiscount(), name, rule: rule(ruleChanges), ...more });
const line = (quantity, unitPrice = 100, more = {}) => ({ slug: 'tee', kind: 'tees', price: 100, unitPrice, quantity, ...more });
const percent = (value, min = 0, by = 'spend') => ({ give: 'percent', by, steps: [{ min, value }] });

const shop = browser({ ip: '10.9.0.1' });
const bag = (quantity = 1, slug = 'sample-tee', color = 'Black', size = 'S') => [{ productSlug: slug, color, size, quantity }];
const ask = (items, more = {}) => shop.post('offers', { items, ...more });
let turn = 0;
const pay = (items, more = {}) => shop.post('checkout/initialize', {
  customerName: 'Test Customer', customerPhone: `024333${String(1000 + (turn += 1))}`, customerEmail: 'web@example.test', shippingAddress: 'Store pickup', shippingCity: 'Store pickup', storePickup: true, expectedDeliveryFee: 0,
  clientRequestId: `discount-test-${turn}`, items, ...more
});
const row = async (id) => (await db.query('SELECT * FROM orders WHERE id = $1', [id])).rows[0];
const settle = (id) => db.query("UPDATE orders SET payment_status = 'paid', status = 'Pending' WHERE id = $1", [id]);
const save = async (discount, id = null) => {
  const answer = await owner.post('admin/discounts', { action: 'save', id, fields: discount });
  assert.equal(answer.status, 200, answer.error);
  return answer.discount;
};
const clear = () => db.query('UPDATE discounts SET removed_at = NOW(), is_on = FALSE WHERE removed_at IS NULL');

// ── The maths ─────────────────────────────────────────────────────

test('a percent, money off, and spend more save more', () => {
  assert.equal(applyRule(rule(percent(10)), [line(3)], null).off, 30);
  assert.equal(applyRule(rule(percent(10, 300)), [line(2)], null).off, 0);
  assert.deepEqual(applyRule(rule(percent(10, 300)), [line(2)], null).next, { missing: 100, by: 'spend', value: 10, gain: 30 });
  assert.equal(applyRule(rule(percent(10, 300)), [line(3)], null).off, 30, 'exactly enough is enough');
  const steps = rule({ steps: [{ min: 200, value: 5 }, { min: 400, value: 10 }] });
  assert.deepEqual([1, 2, 3, 4, 9].map((count) => applyRule(steps, [line(count)], null).off), [0, 10, 15, 40, 90]);
  assert.equal(applyRule(steps, [line(3)], null).next.missing, 100);
  assert.equal(applyRule(rule({ give: 'amount', steps: [{ min: 150, value: 50 }] }), [line(2)], null).off, 50);
  assert.equal(applyRule(rule({ ...percent(20), most: 25 }), [line(5)], null).off, 25, 'never more than the most');
  assert.equal(applyRule(rule(percent(33)), [line(1, 9.99, { price: 9.99 })], null).off, 3.3);
  assert.equal(applyRule(rule({ give: 'amount', by: 'pieces', steps: [{ min: 1, value: 500 }] }), [line(1)], null).off, 90, 'the shop always keeps a tenth');
});

test('cedis off come off every piece, or once from the order, as the admin chose', () => {
  const five = (more = {}) => rule({ give: 'amount', each: true, steps: [{ min: 0, value: 5 }], ...more });
  const shirts = (count) => line(count, 75, { price: 75 });
  assert.deepEqual([1, 2, 3, 10].map((count) => applyRule(five(), [shirts(count)], null).off), [5, 10, 15, 50], 'two T-shirts of 75: 10 off, not 5');
  assert.equal(applyRule(five(), [shirts(1), line(2, 60, { slug: 'cap', kind: 'caps', price: 60 })], null).off, 15, 'different products count together');
  // One saved before there was a choice keeps coming off once.
  for (const each of [false, undefined]) assert.deepEqual([1, 2, 3].map((count) => applyRule(five({ each, by: 'pieces', steps: [{ min: 1, value: 5 }] }), [shirts(count)], null).off), [5, 5, 5]);
  assert.equal(applyRule(five({ on: 'types', types: ['caps'] }), [shirts(2), line(2, 60, { slug: 'cap', kind: 'caps', price: 60 })], null).off, 10, 'only the pieces it is for');
  assert.equal(applyRule(five(), [line(10, 60, { price: 75 })], null).off, 0, 'not on wholesale prices, unless you say so');
  assert.equal(applyRule(five({ most: 12 }), [shirts(4)], null).off, 12, 'never more than the most for one order');
  assert.equal(applyRule(five({ steps: [{ min: 0, value: 50 }] }), [shirts(1), line(1, 20, { slug: 'pin', price: 20 })], null).off, 68, 'a cheap piece keeps a tenth of its own price: 50 + 18');
  const more = five({ by: 'pieces', steps: [{ min: 2, value: 5 }, { min: 5, value: 8 }] });
  assert.deepEqual([1, 2, 4, 5].map((count) => applyRule(more, [shirts(count)], null).off), [0, 10, 20, 40]);
  assert.deepEqual(applyRule(more, [shirts(4)], null).next, { missing: 1, by: 'pieces', value: 8, gain: 40 });
  assert.equal(nudgeWords(more, applyRule(more, [shirts(4)], null).next), 'Add 1 more piece to get GH₵8 off each piece');
});

test('buy some, get some free: the cheapest ones, and every full round counts', () => {
  const three = rule({ give: 'gift', steps: [], buy: 3, free: 1 });
  const mixed = [line(2, 100), line(2, 60, { slug: 'cap', price: 60 })];
  assert.equal(applyRule(three, [line(3)], null).off, 0);
  assert.equal(applyRule(three, [line(3)], null).next.missing, 1);
  assert.equal(applyRule(three, mixed, null).off, 60);
  assert.equal(applyRule(three, [line(8)], null).off, 200);
  assert.equal(nudgeWords(three, applyRule(three, [line(3)], null).next), 'Add 1 more piece, the cheapest one is free');
});

test('only on what it is for, and not on wholesale prices unless you say so', () => {
  const caps = line(2, 60, { slug: 'cap', kind: 'caps', price: 60 });
  assert.equal(applyRule(rule({ ...percent(10), on: 'types', types: ['caps'] }), [line(2), caps], null).off, 12);
  assert.equal(applyRule(rule({ ...percent(10), on: 'products', products: ['tee'] }), [line(2), caps], null).off, 20);
  assert.equal(applyRule(rule(percent(10)), [line(10, 80)], null).off, 0);
  assert.equal(applyRule(rule({ ...percent(10), wholesaleToo: true }), [line(10, 80)], null).off, 80);
});

test('free delivery pays the delivery, up to the most, and nothing else', () => {
  const free = rule({ give: 'delivery', steps: [{ min: 200, value: 0 }] });
  assert.deepEqual([applyRule(free, [line(2)], 35).delivery, applyRule(free, [line(2)], 35).goods], [35, 0]);
  assert.equal(applyRule(free, [line(1)], 35).off, 0);
  assert.equal(applyRule(rule({ give: 'delivery', steps: [{ min: 0, value: 20 }] }), [line(1)], 35).off, 20);
  assert.equal(applyRule(free, [line(2)], null).reached, true, 'before the delivery is chosen it is promised, not counted');
});

test('it reads like a person wrote it', () => {
  assert.equal(discountWords(rule(percent(10))), '10% off everything');
  assert.equal(discountWords(rule({ ...percent(10, 300), on: 'types', types: ['tees', 'caps'] })), '10% off when you spend GH₵300 on Tees and Caps');
  assert.equal(discountWords(rule({ by: 'pieces', steps: [{ min: 3, value: 5 }, { min: 6, value: 12 }] })), 'Buy 3 pieces, get 5% off. Buy 6 pieces, get 12% off');
  assert.equal(discountWords(rule({ give: 'gift', buy: 3, free: 1 })), 'Buy 3, get 1 free');
  assert.equal(discountWords(rule({ give: 'delivery', steps: [{ min: 400, value: 0 }] })), 'Free delivery when you spend GH₵400');
  assert.equal(discountLabel(rule(percent(10, 5, 'pieces'))), '10% off from 5');
  // Cedis always say what they come off.
  const cash = (each, min, by = 'spend', more = {}) => rule({ give: 'amount', each, by, steps: [{ min, value: 5 }], ...more });
  assert.deepEqual([discountWords(cash(true, 0)), discountLabel(cash(true, 0))], ['GH₵5 off each piece', 'GH₵5 off each']);
  assert.equal(discountWords(cash(true, 0, 'spend', { on: 'types', types: ['tees'] })), 'GH₵5 off each piece on Tees');
  assert.deepEqual([discountWords(cash(true, 2, 'pieces')), discountLabel(cash(true, 2, 'pieces'))], ['GH₵5 off each piece when you buy 2 pieces', 'GH₵5 off each from 2']);
  assert.deepEqual([discountWords(cash(false, 200)), discountLabel(cash(false, 200))], ['GH₵5 off your order when you spend GH₵200', 'GH₵5 off from GH₵200']);
  assert.deepEqual([discountWords(cash(undefined, 1, 'pieces')), discountWords(cash(false, 1, 'pieces', { on: 'types', types: ['caps'] }))], ['GH₵5 off your order', 'GH₵5 off your order when you buy Caps']);
});

test('mistakes that would cost money are refused, in plain words', () => {
  const wrong = (ruleChanges, more) => discountProblem(fields('Sale', ruleChanges, more));
  assert.equal(wrong(percent(10)), null);
  assert.match(wrong(percent(95)), /1 to 90/);
  assert.match(wrong({ give: 'amount', steps: [{ min: 40, value: 50 }] }), /more than the GH₵50/);
  assert.equal(wrong({ give: 'amount', each: true, steps: [{ min: 0, value: 5 }] }), null, 'off each piece it needs no amount to spend first');
  assert.match(wrong({ steps: [{ min: 200, value: 10 }, { min: 400, value: 5 }] }), /give more/);
  assert.match(wrong({ steps: [{ min: 400, value: 5 }, { min: 200, value: 10 }] }), /ask for more/);
  assert.match(wrong({ give: 'gift', buy: 1, free: 2 }), /more free pieces/);
  assert.match(wrong({ on: 'types' }), /what kind/);
  assert.match(wrong({}, { code: 'A!' }), /at least 3/);
  assert.match(wrong({}, { endsAt: '2020-01-01T00:00:00.000Z' }), /already over/);
  assert.match(discountProblem({ ...fields(''), name: ' ' }), /name/);
});

test('it knows if it runs, waits, is off or is over', () => {
  const at = (changes, uses = 0) => discountState({ isOn: true, startsAt: null, endsAt: null, maxUses: null, ...changes }, uses);
  assert.deepEqual([at({}), at({ isOn: false }), at({ startsAt: '2999-01-01T00:00:00Z' }), at({ endsAt: '2020-01-01T00:00:00Z' }), at({ maxUses: 5 }, 5)], ['running', 'off', 'soon', 'ended', 'ended']);
});

// ── In the shop ───────────────────────────────────────────────────

test('the bag, the payment and the saved order all say the same', async () => {
  await clear();
  const discount = await save(fields('Big bag', percent(10, 200)));
  assert.match((await ask(bag(1))).nudge, /^Add GH₵80 more to get 10% off$/);
  const seen = await ask(bag(2));
  assert.deepEqual([seen.offer.name, seen.offer.off, seen.offer.words], ['Big bag', 24, '10% off when you spend GH₵200']);
  const paid = await pay(bag(2), { expectedDiscount: 24 });
  // 240 − 24 = 216, and 2% of what is really paid: 4.32.
  assert.deepEqual([paid.status, paid.subtotal, paid.discount, paid.serviceCharge, paid.total, paid.amount], [200, 240, 24, 4.32, 220.32, 22032]);
  const saved = await row(paid.orderId);
  assert.deepEqual([Number(saved.discount), Number(saved.price), saved.discount_id, saved.discount_name], [24, 220.32, discount.id, 'Big bag']);
  assert.ok(paid.metadata.custom_fields.some((field) => field.display_name === 'Discount' && /24/.test(field.value)));
});

test('GH₵5 off each piece: two T-shirts pay GH₵10 less, in the bag, at the payment and in person', async () => {
  await clear();
  const each = { give: 'amount', each: true, steps: [{ min: 0, value: 5 }] };
  const discount = await save(fields('Five off', each));
  assert.equal(discount.rule.each, true);
  assert.deepEqual([(await ask(bag(1))).offer.off, (await ask(bag(2))).offer.off, (await ask(bag(2))).offer.words], [5, 10, 'GH₵5 off each piece']);
  const paid = await pay(bag(2), { expectedDiscount: 10 });
  // 240 − 10 = 230, and 2% of it: 4.60.
  assert.deepEqual([paid.status, paid.discount, paid.total], [200, 10, 234.6], paid.error);
  assert.equal(Number((await row(paid.orderId)).discount), 10);
  assert.equal((await pay(bag(2), { expectedDiscount: 5 })).status, 409, 'never charged another price than the one they saw');
  const made = await owner.post('admin/orders/create', { items: bag(2), deliveryMode: 'pickup', expectedDeliveryFee: 0, paidNow: true, paymentMethod: 'CASH', clientRequestId: `each-piece-${turn += 1}`, offerId: discount.id });
  assert.deepEqual([made.status, made.order.discount, made.order.price], [200, 10, 230], made.error);
  const { past } = await owner.post('admin/discounts', { action: 'try', rule: rule(each) });
  assert.ok(past.cost >= 10);
  // Changed to once per order: it counts at once, and the record says what changed.
  await save(fields('Five off', { give: 'amount', each: false, steps: [{ min: 100, value: 5 }] }), discount.id);
  assert.equal((await ask(bag(2))).offer.off, 5);
  const { rows: [change] } = await db.query("SELECT before, after FROM admin_activity WHERE target_name = 'Five off' AND action = 'discount_edited'");
  assert.deepEqual([change.before.deal, change.after.deal], ['GH₵5 off each piece', 'GH₵5 off your order when you spend GH₵100']);
  // A choice left over from cedis never counts on another kind.
  assert.equal((await save(fields('Ten', { ...percent(10), each: true }))).rule.each, false);
});

test('changing a running discount counts at once, everywhere, and touches no order that is already made', async () => {
  await clear();
  const five = { give: 'amount', each: true, steps: [{ min: 0, value: 5 }] };
  const discount = await save(fields('Promo', five, { endsAt: '2999-01-01T00:00:00.000Z' }));
  const old = await pay(bag(2), { expectedDiscount: 10 });
  await settle(old.orderId);
  const sale = (more) => owner.post('admin/orders/create', { items: bag(2), deliveryMode: 'pickup', expectedDeliveryFee: 0, paidNow: true, paymentMethod: 'CASH', clientRequestId: `edit-promo-${turn += 1}`, offerId: discount.id, ...more });

  const now = await save(fields('Promo', { ...five, steps: [{ min: 0, value: 8 }], most: 40, on: 'products', products: ['sample-tee'] }, { endsAt: '2999-01-01T00:00:00.000Z', maxUses: 50 }), discount.id);
  assert.deepEqual([now.id, now.isOn], [discount.id, true], 'the same one, still on');
  assert.deepEqual([(await ask(bag(2))).offer.off, (await ask(bag(9))).offer.off], [16, 40]);
  assert.equal((await shop.send('GET', 'offers')).offers[0].words, 'GH₵8 off each piece on chosen products');
  // Someone at the payment, and a worker in the middle of a sale, are told before anything is saved.
  const late = await pay(bag(2), { expectedDiscount: 10 });
  assert.deepEqual([late.status, late.code, late.offered.offer.off], [409, 'discount_changed', 16]);
  const told = await sale({ expectedDiscount: 10 });
  assert.deepEqual([told.status, told.code, told.stillOn], [409, 'discount_changed', true]);
  assert.match(told.error, /“Promo” was just changed\. Now it is GH₵16\.00 off/);
  const made = await sale({ expectedDiscount: 16 });
  assert.deepEqual([made.status, made.order.discount], [200, 16], made.error);
  assert.deepEqual([Number((await row(old.orderId)).discount), Number((await row(old.orderId)).price)], [10, 234.6], 'what was paid stays paid');

  // Switched off, changed, and on again: it stays off until someone switches it on.
  await owner.post('admin/discounts', { action: 'switch', id: discount.id, on: false });
  assert.equal((await save(fields('Promo', five), discount.id)).isOn, false);
  assert.equal((await ask(bag(2))).offer, null);
  await owner.post('admin/discounts', { action: 'switch', id: discount.id, on: true });
  assert.equal((await ask(bag(2))).offer.off, 10);

  // Everything that was changed is written down, not only the deal.
  const { rows: [first] } = await db.query("SELECT before, after FROM admin_activity WHERE target_name = 'Promo' AND action = 'discount_edited' ORDER BY id LIMIT 1");
  assert.deepEqual(first.after, { deal: 'GH₵8 off each piece on chosen products', most: 'GH₵40', chosen: ['sample-tee'], limit: '50 times' });
  await owner.post('admin/discounts', { action: 'remove', id: discount.id });
  assert.equal((await owner.post('admin/discounts', { action: 'save', id: discount.id, fields: fields('Promo', five) })).status, 404, 'a removed one does not come back');
});

test('one order gets one discount, the best one. They never add up', async () => {
  await clear();
  await save(fields('Small', percent(5)));
  await save(fields('Best', { give: 'gift', steps: [], buy: 2, free: 1 }));
  await save(fields('Code', percent(10), { code: 'TEN' }));
  assert.deepEqual([(await ask(bag(1))).offer.name, (await ask(bag(3))).offer.name], ['Small', 'Best']);
  const typed = await ask(bag(3), { code: 'ten' });
  assert.deepEqual([typed.offer.name, typed.offer.off, typed.codeError], ['Best', 120, 'You already get more with “Best”.']);
  assert.equal((await ask(bag(1), { code: 'ten' })).offer.name, 'Code');
  assert.equal((await pay(bag(3), { discountCode: 'TEN' })).discount, 120);
});

test('nobody is charged another price than the one on the screen', async () => {
  await clear();
  const discount = await save(fields('Sale', percent(10)));
  const count = async () => Number((await db.query('SELECT COUNT(*) AS n FROM orders')).rows[0].n);
  const before = await count();
  await owner.post('admin/discounts', { action: 'switch', id: discount.id, on: false });
  const late = await pay(bag(1), { expectedDiscount: 12 });
  assert.deepEqual([late.status, late.code, await count()], [409, 'discount_changed', before], 'it ended while they typed: nothing is saved, they are asked again');
  assert.equal(late.offered.offer, null, 'and the page is told what they get now');
  assert.equal((await pay(bag(1), { expectedDiscount: 0 })).total, 122.4);
  const cheat = await pay(bag(1), { expectedDiscount: 100, discountCode: 'FREE' });
  assert.equal(cheat.status, 409);
  await owner.post('admin/discounts', { action: 'switch', id: discount.id, on: true });
  assert.equal((await pay(bag(1))).discount, 12, 'a page that was open before still gets it');
});

test('some kinds means the tabs of the shop, whatever is typed as the category', async () => {
  await clear();
  await db.query("UPDATE products SET category = '300 gsm' WHERE slug = 'sample-tee'");
  await save(fields('Only tees', { ...percent(10), on: 'types', types: ['tees'] }));
  assert.equal((await ask(bag(1))).offer.words, '10% off Tees');
  await save(fields('Only caps', { ...percent(50), on: 'types', types: ['caps'] }));
  assert.equal((await ask(bag(1))).offer.name, 'Only tees');
  assert.equal((await owner.post('admin/discounts', { action: 'save', id: null, fields: fields('Odd', { on: 'types', types: ['300 gsm'] }) })).status, 400);
});

test('codes: wrong, over, not for this bag, and why', async () => {
  await clear();
  await save(fields('Friends', percent(20, 200), { code: 'friends-20' }));
  const { codes, offers } = await shop.send('GET', 'offers');
  assert.deepEqual([codes, offers], [true, []], 'the shop knows there is a code, never which one');
  assert.equal((await ask(bag(2), { code: 'Friends 20' })).offer.off, 48, 'spaces, dashes and small letters do not matter');
  assert.match((await ask(bag(1), { code: 'FRIENDS20' })).codeError, /^Add GH₵80 more/);
  assert.match((await ask(bag(2), { code: 'FRIEND' })).codeError, /not right/);
  await db.query("UPDATE discounts SET ends_at = NOW() - INTERVAL '1 minute' WHERE code = 'FRIENDS20'");
  assert.match((await ask(bag(2), { code: 'FRIENDS20' })).codeError, /has ended/);
  assert.equal((await pay(bag(2), { discountCode: 'FRIENDS20' })).discount, 0);
  assert.equal((await owner.post('admin/discounts', { action: 'save', id: null, fields: fields('Copy', {}, { code: 'FRIENDS20' }) })).status, 409);
});

test('the last use is given once, also when two people pay at the same moment', async () => {
  await clear();
  await save(fields('First two', percent(10), { maxUses: 2 }));
  const all = await Promise.all(Array.from({ length: 5 }, () => pay(bag(1), { expectedDiscount: 12 })));
  assert.deepEqual(all.map(({ status }) => status).sort(), [200, 200, 409, 409, 409]);
  // Someone who walked away gives their place back after an hour.
  await db.query("UPDATE orders SET created_at = NOW() - INTERVAL '2 hours' WHERE id = $1", [all.find(({ status }) => status === 200).orderId]);
  assert.equal((await pay(bag(1), { expectedDiscount: 12 })).status, 200);
});

test('once each, and first orders only, go by the phone number however it is typed', async () => {
  await clear();
  await save(fields('Welcome', percent(10), { newOnly: true, once: true }));
  const hint = await ask(bag(1));
  assert.deepEqual([hint.offer, hint.nudge], [null, 'First order? 10% off everything. We check it at checkout']);
  const first = await pay(bag(1), { customerPhone: '024 555 0001', expectedDiscount: 12 });
  assert.equal(first.status, 200);
  assert.equal((await pay(bag(1), { customerPhone: '0245550001', expectedDiscount: 12 })).status, 200, 'closing the payment and trying again is fine');
  await settle(first.orderId);
  assert.equal((await ask(bag(1), { phone: '+233245550001' })).offer, null);
  assert.equal((await pay(bag(1), { customerPhone: '+233 24 555 0001' })).discount, 0);
  assert.equal((await ask(bag(1), { phone: '0245550002' })).offer.off, 12);
});

test('free delivery comes off the delivery, and the fee stays on the order', async () => {
  await clear();
  await save(fields('We bring it', { give: 'delivery', steps: [{ min: 100, value: 0 }] }));
  const seen = await ask(bag(1));
  assert.deepEqual([seen.offer.later, seen.offer.off], [true, 0]);
  const sent = await pay(bag(1), { storePickup: undefined, outsideAccraStation: true, shippingCity: 'Ashanti', shippingAddress: 'Kumasi', expectedDeliveryFee: 10, expectedDiscount: 10 });
  assert.deepEqual([sent.status, sent.discount, sent.total], [200, 10, 122.4], sent.error);
  assert.equal(Number((await row(sent.orderId)).delivery_fee), 10);
  assert.equal((await pay(bag(1), { expectedDiscount: 0 })).status, 200, 'nothing to take off a free pickup');
});

test('the team can give one in person, and it counts', async () => {
  await clear();
  const discount = await save(fields('Counter', { give: 'gift', steps: [], buy: 2, free: 1 }, { maxUses: 1 }));
  const sale = (more) => owner.post('admin/orders/create', { items: bag(3), deliveryMode: 'pickup', expectedDeliveryFee: 0, paidNow: true, paymentMethod: 'CASH', clientRequestId: `in-person-${turn += 1}`, ...more });
  const made = await sale({ offerId: discount.id, extras: [{ label: 'Printing', amount: 30 }] });
  assert.deepEqual([made.status, made.order.discount, made.order.price, made.order.offer.name], [200, 120, 270, 'Counter'], made.error);
  const { rows: [kept] } = await db.query('SELECT created_by_name, paid_by_name FROM orders WHERE id = $1', [made.order.id]);
  assert.ok(kept.created_by_name && kept.paid_by_name, 'who sold it is still written down');
  assert.equal((await sale({ offerId: discount.id })).status, 409, 'all used');
  const edited = await owner.post('admin/orders', { action: 'editOrder', orderId: made.order.id, items: bag(3), confirmAdditionalPaid: true });
  assert.deepEqual([edited.status, edited.order.discount], [200, 0], edited.error);
  assert.equal((await row(made.order.id)).discount_id, null, 'taken off an order, it is free again');
  assert.equal((await sale({ offerId: discount.id })).status, 200);
  assert.equal((await sale({ discountType: 'amount', discountValue: 20 })).order.discount, 20, 'typing one in by hand works as before');
});

test('the ready-made ideas are good as they are, and fit the shop', async () => {
  const { discountIdeas, niceAmount, weekend } = await load('discount-ideas');
  const now = new Date('2027-01-06T10:00:00Z');
  const ideas = discountIdeas({ orders: 40, spend: 240, slow: ['sample-tee'] }, ['WELCOME10'], now);
  assert.equal(ideas.length, 10);
  for (const { key, fields: made } of ideas) assert.equal(discountProblem({ ...made, name: made.name || discountLabel(made.rule) }, now), null, key);
  assert.equal(applyRule(ideas[0].fields.rule, [line(2)], null).off, 10, 'the first one takes GH₵5 off every piece');
  assert.equal(ideas.find(({ key }) => key === 'bigger').fields.rule.steps[0].min, 300, 'a quarter more than the usual order');
  assert.equal(ideas.find(({ key }) => key === 'welcome').fields.code, 'WELCOME102', 'never a code that is taken');
  assert.deepEqual([niceAmount(301), niceAmount(1210), niceAmount(62)], [310, 1250, 65]);
  // Wednesday looks ahead; Saturday is in the middle of it.
  assert.deepEqual(weekend(now), { startsAt: '2027-01-08T17:00:00.000Z', endsAt: '2027-01-10T23:59:00.000Z' });
  assert.deepEqual(weekend(new Date('2027-01-09T10:00:00Z')), { startsAt: null, endsAt: '2027-01-10T23:59:00.000Z' });
  assert.deepEqual(discountIdeas({ orders: 0, spend: 0, slow: [] }, [], now).map(({ key }) => key).includes('slow'), false);
});

// ── In the admin ──────────────────────────────────────────────────

test('only trusted people run discounts, and everything is written down', async () => {
  await clear();
  const manager = browser({ ip: '10.9.0.7' });
  const { JOBS } = await load('staff-permissions');
  await hire(owner, manager, { email: 'manager@example.test', name: 'Yaw Manager', permissions: JOBS.find((job) => job.key === 'manager').permissions });
  for (const person of [browser(), manager]) assert.ok([401, 403].includes((await person.post('admin/discounts', { action: 'save', id: null, fields: fields('Mine') })).status));
  const discount = await save(fields('Weekend', percent(10)));
  await save(fields('Weekend', percent(15)), discount.id);
  await owner.post('admin/discounts', { action: 'switch', id: discount.id, on: false });
  await owner.post('admin/discounts', { action: 'remove', id: discount.id });
  const lines = (await db.query("SELECT action, after FROM admin_activity WHERE target_name = 'Weekend' ORDER BY id")).rows;
  assert.deepEqual(lines.map(({ action }) => action), ['discount_added', 'discount_edited', 'discount_off', 'discount_removed']);
  assert.equal(lines[1].after.deal, '15% off everything');
  assert.ok((await listActivity({ actions: ['discount_removed'] })).entries?.length !== 0);
});

test('it can be tried on past orders before it costs anything', async () => {
  await clear();
  await db.query("DELETE FROM orders");
  for (const quantity of [1, 1, 2, 3]) await settle((await pay(bag(quantity))).orderId);
  const { past } = await owner.post('admin/discounts', { action: 'try', rule: rule(percent(10, 200)) });
  assert.deepEqual([past.orders, past.got, past.cost, past.sold], [4, 2, 60, 600]);
  const { listDiscounts, shopHabits } = await load('discounts-db');
  assert.deepEqual((await shopHabits()).slow, [], 'what came in this month is new, not old');
  await db.query("UPDATE products SET created_at = NOW() - INTERVAL '40 days'");
  const habits = await shopHabits();
  assert.deepEqual([habits.orders, habits.spend, habits.slow.includes('sample-tee')], [4, 240, false]);
  assert.ok(habits.slow.length > 0);
  await save(fields('Count me', percent(10)));
  await settle((await pay(bag(1), { expectedDiscount: 12 })).orderId);
  const [first] = await listDiscounts();
  assert.deepEqual([first.name, first.uses, first.given, first.sold, first.state], ['Count me', 1, 12, 110.16, 'running']);
});
