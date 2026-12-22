import assert from 'node:assert/strict';
import test from 'node:test';
import {
  describeNewlyPaid,
  findNewlyPaidOrders,
  isPaymentCheckDue,
  PAYMENT_CHECK_MS,
  paidOrderIds
} from '../src/lib/order-auto-sync.ts';

const orders = [
  { id: 1, orderNumber: 'RD-1', paymentStatus: 'paid', customerName: 'Ama', price: 250 },
  { id: 2, paymentStatus: 'unpaid', customerName: 'Kofi', price: 120 },
  { id: 3, orderNumber: 'RD-3', paymentStatus: 'paid', customerName: '', price: 80.5 }
];

test('the first load announces nothing', () => {
  assert.deepEqual(findNewlyPaidOrders(null, orders), []);
});

test('only orders that became paid since the last list are announced', () => {
  const before = paidOrderIds([{ id: 1, paymentStatus: 'paid' }, { id: 2, paymentStatus: 'unpaid' }]);
  const after = [...orders.slice(0, 1), { ...orders[1], paymentStatus: 'paid' }, orders[2]];
  assert.deepEqual(findNewlyPaidOrders(before, after).map((order) => order.id), [2, 3]);
  assert.deepEqual(findNewlyPaidOrders(paidOrderIds(after), after), []);
});

test('the payment check runs on its own interval, shared across tabs', () => {
  const now = 1_000_000_000;
  assert.equal(isPaymentCheckDue(null, now), true);
  assert.equal(isPaymentCheckDue(Number.NaN, now), true);
  assert.equal(isPaymentCheckDue(now - 1_000, now), false);
  assert.equal(isPaymentCheckDue(now - PAYMENT_CHECK_MS, now), true);
  assert.equal(isPaymentCheckDue(now + 60_000, now), true, 'a clock that moved back does not block it');
});

test('the message names one order, or counts several', () => {
  assert.equal(describeNewlyPaid([orders[0]]), 'New paid order #RD-1 from Ama (GH₵250.00).');
  assert.equal(describeNewlyPaid([orders[2]]), 'New paid order #RD-3 (GH₵80.50).');
  assert.equal(describeNewlyPaid(orders), '3 new paid orders came in.');
  assert.equal(describeNewlyPaid([]), '');
});
