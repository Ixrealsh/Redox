import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

// The SQL under test is read straight out of catalog-db.ts, so these checks
// follow the real statements rather than a copy of them.
const source = await readFile(new URL('../src/lib/catalog-db.ts', import.meta.url), 'utf8');

function grab(pattern, label) {
  const found = source.match(pattern)?.[1];
  assert.ok(found, `${label} is present`);
  return found;
}

const addColumnsSql = grab(/(ALTER TABLE orders\s+ADD COLUMN IF NOT EXISTS admin_sms_sent[\s\S]*?)`;/, 'the SMS columns');
const setDefaultSql = grab(/await sql`(ALTER TABLE orders ALTER COLUMN admin_sms_sent SET DEFAULT FALSE)`/, 'the admin_sms_sent default');
const missingSql = grab(/export async function listDbOrdersMissingSms[\s\S]*?const rows = await sql`([\s\S]*?)`;/, 'the missing-SMS query');
const claimSql = grab(/export async function claimDbOrderSms[\s\S]*?const rows = await sql`([\s\S]*?)`;/, 'the SMS claim');
const adminClaimSql = grab(/export async function claimDbOrderAdminSms[\s\S]*?const rows = await sql`([\s\S]*?)`;/, 'the admin SMS claim');
const maxAttempts = Number(grab(/export const SMS_MAX_ATTEMPTS = (\d+);/, 'SMS_MAX_ATTEMPTS'));
const windowHours = Number(grab(/export const SMS_RETRY_WINDOW_HOURS = (\d+);/, 'SMS_RETRY_WINDOW_HOURS'));

/** Turns a tagged-template body into a positional query, `${x}` → `$n`. */
function bind(text, values) {
  let index = 0;
  const query = text.replace(/\$\{[^}]+\}/g, () => `$${++index}`);
  assert.equal(index, values.length, 'every placeholder has a value');
  return [query, values];
}

async function database() {
  const db = new PGlite();
  await db.exec(`
    CREATE TABLE orders (
      id SERIAL PRIMARY KEY,
      payment_status TEXT NOT NULL DEFAULT 'paid',
      sms_sent BOOLEAN NOT NULL DEFAULT FALSE,
      sms_deferred BOOLEAN NOT NULL DEFAULT FALSE,
      paid_at TIMESTAMPTZ DEFAULT NOW(),
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);
  return db;
}

async function migrate(db) {
  await db.exec(addColumnsSql);
  await db.exec(setDefaultSql);
}

const missingIds = async (db) =>
  (await db.query(...bind(missingSql, [maxAttempts, windowHours, 50]))).rows.map((row) => row.id);

test('orders that existed before the change never text the admin again', async () => {
  const db = await database();
  await db.exec(`INSERT INTO orders DEFAULT VALUES;`);
  await migrate(db);
  await migrate(db); // runs on every cold start: must stay put
  await db.exec(`INSERT INTO orders DEFAULT VALUES;`);

  const { rows } = await db.query('SELECT id, admin_sms_sent FROM orders ORDER BY id');
  assert.deepEqual(rows, [
    { id: 1, admin_sms_sent: true },
    { id: 2, admin_sms_sent: false }
  ]);

  const claim = async (id) => (await db.query(...bind(adminClaimSql, [id]))).rows.length > 0;
  assert.equal(await claim(1), false, 'an old order is already told');
  assert.equal(await claim(2), true, 'a new order tells the admin once');
  assert.equal(await claim(2), false, '…and never twice');
});

test('the sweep only retries recent orders, and only a few times', async () => {
  const db = await database();
  await migrate(db);
  await db.exec(`
    INSERT INTO orders (paid_at, created_at) VALUES
      (NOW() - INTERVAL '1 hour', NOW() - INTERVAL '1 hour'),
      (NOW() - INTERVAL '3 days', NOW() - INTERVAL '3 days'),
      (NULL, NOW() - INTERVAL '40 days');
    INSERT INTO orders (payment_status) VALUES ('unpaid');
    INSERT INTO orders (sms_deferred) VALUES (TRUE);
  `);
  assert.deepEqual(await missingIds(db), [1], 'old, unpaid and held orders are left alone');

  // Each send claims (and counts) an attempt; a failure frees the claim again.
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    assert.deepEqual(await missingIds(db), [1], `retried before attempt ${attempt}`);
    const claimed = await db.query(...bind(claimSql, [1]));
    assert.equal(claimed.rows.length, 1);
    await db.exec('UPDATE orders SET sms_sent = FALSE WHERE id = 1');
  }
  assert.deepEqual(await missingIds(db), [], `gives up after ${maxAttempts} attempts`);
});
