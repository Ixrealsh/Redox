import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { orderNumberIndexSql, orderNumberSchemaSql } from '../src/lib/order-number-sql.ts';
import { phonePaymentGuardSql } from '../src/lib/phone-payment-sql.ts';
import { earnsOrderNumber, formatOrderNumber, orderLabel, parsePublicOrderId } from '../src/lib/order-reference.ts';
import { cleanupBlocker, parseCleanupCriteria, SINGLE_ORDER_CRITERIA } from '../src/lib/order-cleanup-rules.ts';

const source = await readFile(new URL('../src/lib/catalog-db.ts', import.meta.url), 'utf8');
const deleteSql = source.match(/export async function deleteDbUnconfirmedOrders[\s\S]*?const rows = await sql`([\s\S]*?)`;/)?.[1];
assert.ok(deleteSql, 'the cleanup DELETE is present');

async function database() {
  const db = new PGlite();
  await db.exec(`
    CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ DEFAULT NOW());
    CREATE TABLE orders (
      id SERIAL PRIMARY KEY,
      payment_status TEXT NOT NULL DEFAULT 'unpaid',
      payment_method TEXT NOT NULL DEFAULT 'PAYSTACK',
      status TEXT NOT NULL DEFAULT 'Awaiting Payment',
      payment_reference TEXT, momo_number TEXT, price NUMERIC DEFAULT 100,
      items JSONB DEFAULT '[]', customer_phone TEXT DEFAULT '0240000000', customer_email TEXT DEFAULT 'a@b.co',
      paystack_transaction_id TEXT, relay JSONB,
      stock_reserved BOOLEAN NOT NULL DEFAULT FALSE, stock_released BOOLEAN NOT NULL DEFAULT FALSE
    );
    ${phonePaymentGuardSql}
    CREATE TRIGGER orders_phone_payment_guard BEFORE UPDATE OR DELETE ON orders
    FOR EACH ROW EXECUTE FUNCTION guard_phone_payment();
  `);
  return db;
}

async function migrate(db) {
  for (const statement of orderNumberSchemaSql) await db.exec(statement);
  await db.exec(orderNumberIndexSql);
}

async function numbers(db) {
  const { rows } = await db.query('SELECT id, order_number FROM orders ORDER BY id');
  return Object.fromEntries(rows.map((row) => [row.id, row.order_number]));
}

const pay = (db, id) => db.exec(`UPDATE orders SET payment_status = 'paid', status = 'Pending' WHERE id = ${id}`);

test('existing confirmed orders keep their numbers; unconfirmed checkouts lose theirs', async () => {
  const db = await database();
  try {
    await db.exec(`
      INSERT INTO orders (payment_status, payment_method, status) VALUES
        ('paid', 'PAYSTACK', 'Pending'),            -- 1: paid
        ('unpaid', 'PAYSTACK', 'Awaiting Payment'), -- 2: checkout never paid
        ('unpaid', 'COD', 'Pending'),               -- 3: cash on delivery
        ('failed', 'PAYSTACK', 'Payment Failed'),   -- 4: declined
        ('refunded', 'PAYSTACK', 'Cancelled'),      -- 5: was paid
        ('unpaid', 'MOMO', 'Processing');           -- 6: admin chose to fulfil it
    `);
    await migrate(db);
    assert.deepEqual(await numbers(db), { 1: 1, 2: null, 3: 3, 4: null, 5: 5, 6: 6 });

    await migrate(db); // every cold start runs it again
    assert.deepEqual(await numbers(db), { 1: 1, 2: null, 3: 3, 4: null, 5: 5, 6: 6 }, 'running again changes nothing');

    // Checkout 2 was once shown as RD-2. Paid now, it is numbered after every
    // old row id, so no number repeats one a customer saw before.
    await pay(db, 2);
    assert.equal((await numbers(db))[2], 7);
  } finally { await db.close(); }
});

test('numbers are given in the order payments are confirmed, without gaps', async () => {
  const db = await database();
  try {
    await migrate(db);
    await db.exec(`INSERT INTO orders DEFAULT VALUES; INSERT INTO orders DEFAULT VALUES; INSERT INTO orders DEFAULT VALUES;`);
    assert.deepEqual(await numbers(db), { 1: null, 2: null, 3: null }, 'a checkout waiting on payment has no number');

    await db.exec(`UPDATE orders SET payment_status = 'failed', status = 'Payment Failed' WHERE id = 1`);
    await db.exec(`UPDATE orders SET payment_status = 'abandoned' WHERE id = 1`);
    assert.equal((await numbers(db))[1], null, 'a failed or abandoned payment never gets one');

    await pay(db, 3);
    await pay(db, 2);
    assert.deepEqual(await numbers(db), { 1: null, 2: 2, 3: 1 }, 'first confirmed, first numbered');

    // A confirmation that rolls back takes its number with it.
    await db.exec(`BEGIN; UPDATE orders SET payment_status = 'paid' WHERE id = 1; ROLLBACK;`);
    await pay(db, 1);
    assert.equal((await numbers(db))[1], 3, 'no gap after a rollback');
  } finally { await db.close(); }
});

test('cash on delivery and orders being fulfilled are numbered at once; a number never changes', async () => {
  const db = await database();
  try {
    await migrate(db);
    await db.exec(`INSERT INTO orders (payment_method, status) VALUES ('COD', 'Pending')`);
    await db.exec(`INSERT INTO orders (payment_status, payment_method, status) VALUES ('paid', 'CASH', 'Delivered')`);
    await db.exec(`INSERT INTO orders DEFAULT VALUES`);
    await db.exec(`UPDATE orders SET status = 'Processing' WHERE id = 3`);
    assert.deepEqual(await numbers(db), { 1: 1, 2: 2, 3: 3 });

    await db.exec(`UPDATE orders SET payment_status = 'unpaid', status = 'Cancelled' WHERE id = 2`);
    await db.exec(`UPDATE orders SET order_number = 999 WHERE id = 1`);
    await db.exec(`UPDATE orders SET order_number = NULL WHERE id = 3`);
    assert.deepEqual(await numbers(db), { 1: 1, 2: 2, 3: 3 }, 'undoing a payment keeps the number; nothing overwrites it');
  } finally { await db.close(); }
});

test('the JavaScript rule matches the database rule', async () => {
  const db = await database();
  try {
    await migrate(db);
    for (const paymentStatus of ['unpaid', 'paid', 'failed', 'abandoned', 'refunded']) {
      for (const paymentMethod of ['PAYSTACK', 'COD', 'CASH', 'MOMO']) {
        for (const status of ['Awaiting Payment', 'Pending', 'Processing', 'Shipped', 'Delivered', 'Cancelled', 'Payment Failed']) {
          const { rows } = await db.query('SELECT order_earns_number($1, $2, $3) AS earns', [paymentStatus, paymentMethod, status]);
          assert.equal(earnsOrderNumber({ paymentStatus, paymentMethod, status }), rows[0].earns, `${paymentStatus}/${paymentMethod}/${status}`);
        }
      }
    }
  } finally { await db.close(); }
});

test('the clean-up delete removes only checkouts that never became orders', async () => {
  const db = await database();
  try {
    await migrate(db);
    await db.exec(`
      INSERT INTO orders (payment_status, status, payment_reference) VALUES
        ('failed', 'Payment Failed', 'RDX-T1'),          -- 1: clear
        ('abandoned', 'Awaiting Payment', 'RDX-T2'),     -- 2: clear
        ('paid', 'Pending', 'RDX-T3'),                   -- 3: paid: keep
        ('unpaid', 'Awaiting Payment', 'RDX-IP-4-x'),    -- 4: phone payment not settled: keep
        ('failed', 'Payment Failed', 'RDX-IP-5-x'),      -- 5: phone payment Paystack declined: clear
        ('unpaid', 'Awaiting Payment', 'RDX-T6'),        -- 6: Relay booked: keep
        ('unpaid', 'Awaiting Payment', 'RDX-T7');        -- 7: holds stock: keep
      UPDATE orders SET relay = '{"deliveryId":"dl_1"}' WHERE id = 6;
      UPDATE orders SET stock_reserved = TRUE WHERE id = 7;
    `);
    const text = deleteSql.replace(/\$\{idsJson\}/g, '$1');
    const { rows } = await db.query(text, [JSON.stringify([1, 2, 3, 4, 5, 6, 7])]);
    assert.deepEqual(rows.map((row) => row.id).sort(), [1, 2, 5]);
    assert.deepEqual(Object.keys(await numbers(db)).map(Number), [3, 4, 6, 7]);

    await assert.rejects(db.exec('DELETE FROM orders WHERE id = 4'), /retained for reconciliation/);

    // Regression: the guard used to return NULL on delete, which silently
    // cancelled every delete, so the admin's Delete button never removed anything.
    const removed = await db.query('DELETE FROM orders WHERE id = 3 RETURNING id');
    assert.equal(removed.rows.length, 1, 'an ordinary delete really deletes');
  } finally { await db.close(); }
});

test('order numbers read and print the same everywhere', () => {
  assert.equal(formatOrderNumber(42), 'RD-42');
  assert.equal(formatOrderNumber(null), undefined);
  assert.equal(formatOrderNumber('0'), undefined);
  assert.equal(parsePublicOrderId('rd-42'), 42);
  assert.equal(orderLabel({ id: 9, orderNumber: 'RD-42' }), '#RD-42');
  assert.equal(orderLabel({ id: 9, paymentReference: 'RDX-TABC-1A2B3C4D' }), 'unconfirmed checkout …2B3C4D');
  assert.doesNotMatch(orderLabel({ id: 9 }), /9/, 'the row id is never presented as a number');
});

test('clean-up rules protect anything confirmed, recent or in progress', () => {
  const now = Date.parse('2026-12-22T12:00:00Z');
  const hoursAgo = (hours) => new Date(now - hours * 3_600_000).toISOString();
  const base = { paymentStatus: 'failed', status: 'Payment Failed', createdAt: hoursAgo(30) };
  const criteria = { kinds: ['failed', 'abandoned'], olderThanHours: 24 };

  assert.equal(cleanupBlocker(base, criteria, now), null);
  assert.match(cleanupBlocker({ ...base, orderNumber: 'RD-5' }, criteria, now), /number/);
  assert.match(cleanupBlocker({ ...base, createdAt: hoursAgo(2) }, criteria, now), /recent/);
  assert.match(cleanupBlocker({ ...base, paymentStatus: 'unpaid' }, criteria, now), /not selected/);
  assert.match(cleanupBlocker({ ...base, status: 'Shipped' }, criteria, now), /fulfilled/);
  assert.match(cleanupBlocker({ ...base, relay: { deliveryId: 'dl_1' } }, criteria, now), /Relay/);
  assert.match(cleanupBlocker({ ...base, createdAt: hoursAgo(0.5) }, SINGLE_ORDER_CRITERIA, now), /recent/, 'never under an hour old');

  assert.equal(parseCleanupCriteria({ kinds: [] }), null);
  assert.equal(parseCleanupCriteria({ kinds: ['paid'] }), null, 'paid is never a clean-up kind');
  assert.deepEqual(parseCleanupCriteria({ kinds: ['unpaid', 'bogus'], olderThanHours: 0 }), { kinds: ['unpaid'], olderThanHours: 1 });
});
