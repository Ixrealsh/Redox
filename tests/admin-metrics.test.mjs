import assert from 'node:assert/strict';
import test from 'node:test';
import {
  countOrdersByDate,
  countOrdersByStatus,
  formatAdminDateTime,
  ghanaDayKey,
  orderDateWindow,
  placedWithin,
  revenueForRange,
  revenueWindow,
  sortOrders
} from '../src/lib/admin-metrics.ts';

test('revenue periods use Ghana calendar boundaries and count paid orders only', () => {
  const now = new Date('2026-10-07T15:00:00Z'); // Wednesday
  const orders = [
    { paymentStatus: 'paid', paidAt: '2026-10-07T00:00:00Z', createdAt: '2026-10-06T12:00:00Z', amountPaid: 90, price: 100 },
    { paymentStatus: 'paid', paidAt: '2026-10-05T00:00:00Z', createdAt: '2026-10-05T00:00:00Z', price: 40 },
    { paymentStatus: 'paid', paidAt: '2026-09-20T00:00:00Z', createdAt: '2026-09-20T00:00:00Z', price: 30 },
    { paymentStatus: 'paid', paidAt: '2026-09-01T00:00:00Z', createdAt: '2026-09-01T00:00:00Z', price: 20 },
    { paymentStatus: 'unpaid', createdAt: '2026-10-07T01:00:00Z', price: 1000 }
  ];
  assert.deepEqual(revenueForRange(orders, 'allTime', now), { amount: 180, count: 4 });
  assert.deepEqual(revenueForRange(orders, 'today', now), { amount: 90, count: 1 });
  assert.deepEqual(revenueForRange(orders, 'week', now), { amount: 130, count: 2 });
  assert.deepEqual(revenueForRange(orders, 'last30', now), { amount: 160, count: 3 });
  assert.deepEqual(revenueForRange(orders, 'lastMonth', now), { amount: 50, count: 2 });
  assert.deepEqual(revenueForRange([
    { paymentStatus: 'paid', paidAt: '2026-10-01T00:00:00Z', createdAt: '2026-10-01T00:00:00Z', price: 75 }
  ], 'lastMonth', now), { amount: 0, count: 0 });
  assert.equal(revenueWindow('week', now).start, Date.parse('2026-10-05T00:00:00Z'));
});

test('admin date and time includes AM or PM', () => {
  assert.match(formatAdminDateTime('2026-10-07T15:00:00Z'), /3:00 PM/);
  assert.match(formatAdminDateTime('2026-10-07T03:00:00Z'), /3:00 AM/);
});

test('order date filters follow the Ghana calendar day', () => {
  const now = new Date('2026-12-24T09:30:00Z'); // Thursday
  const orders = [
    { id: 1, createdAt: '2026-12-24T00:00:00Z', price: 50 },  // today, first second
    { id: 2, createdAt: '2026-12-24T09:00:00Z', price: 300 }, // today
    { id: 3, createdAt: '2026-12-23T23:59:59Z', price: 120 }, // yesterday, last second
    { id: 4, createdAt: '2026-12-18T10:00:00Z', price: 80 },  // 6 days ago: inside the last 7 days
    { id: 5, createdAt: '2026-12-17T23:00:00Z', price: 80 },  // 7 days ago: outside
    { id: 6, createdAt: '2026-11-30T12:00:00Z', price: 999 }, // last month
    { id: 7, createdAt: 'not a date', price: 10 }
  ];
  const ids = (filter, day) => orders.filter((o) => placedWithin(o, orderDateWindow(filter, now, day))).map((o) => o.id);

  assert.deepEqual(ids('today'), [1, 2]);
  assert.deepEqual(ids('yesterday'), [3]);
  assert.deepEqual(ids('last7'), [1, 2, 3, 4]);
  assert.deepEqual(ids('month'), [1, 2, 3, 4, 5]);
  assert.deepEqual(ids('all'), [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(ids('day', '2026-11-30'), [6]);
  assert.deepEqual(ids('day', ''), [1, 2, 3, 4, 5, 6, 7], 'no day picked yet shows everything');
  assert.deepEqual(countOrdersByDate(orders, now), { all: 7, today: 2, yesterday: 1, last7: 4, month: 5 });
  assert.equal(ghanaDayKey(now), '2026-12-24');
});

test('orders sort newest, oldest or by amount without jumping on ties', () => {
  const orders = [
    { id: 1, createdAt: '2026-12-20T10:00:00Z', price: 100 },
    { id: 2, createdAt: '2026-12-22T10:00:00Z', price: 100 },
    { id: 3, createdAt: '2026-12-21T10:00:00Z', price: 450 }
  ];
  assert.deepEqual(sortOrders(orders, 'newest').map((o) => o.id), [2, 3, 1]);
  assert.deepEqual(sortOrders(orders, 'oldest').map((o) => o.id), [1, 3, 2]);
  assert.deepEqual(sortOrders(orders, 'highest').map((o) => o.id), [3, 2, 1]);
  assert.deepEqual(orders.map((o) => o.id), [1, 2, 3], 'the original list is left alone');
});

test('pending orders can be counted and put first', () => {
  const orders = [
    { id: 1, createdAt: '2026-12-20T10:00:00Z', price: 100, status: 'Delivered' },
    { id: 2, createdAt: '2026-12-22T10:00:00Z', price: 100, status: 'Pending' },
    { id: 3, createdAt: '2026-12-24T10:00:00Z', price: 100, status: 'Processing' },
    { id: 4, createdAt: '2026-12-23T10:00:00Z', price: 100, status: 'Pending' },
    { id: 5, createdAt: '2026-12-24T11:00:00Z', price: 100, status: 'Cancelled' }
  ];
  assert.deepEqual(countOrdersByStatus(orders), { Delivered: 1, Pending: 2, Processing: 1, Cancelled: 1 });
  assert.deepEqual(sortOrders(orders, 'pending').map((o) => o.id), [4, 2, 3, 1, 5], 'newest pending first, done and cancelled last');
});
