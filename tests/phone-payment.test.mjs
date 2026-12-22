import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { phonePaymentGuardSql } from '../src/lib/phone-payment-sql.ts';
import { phonePaymentSchema, isSameOriginJson, resolvePhonePaymentEmail } from '../src/lib/in-person-payment.ts';
import { chargeMobileMoney } from '../src/lib/paystack-server.ts';

test('phone requests require consent, supported network and same-origin JSON', () => {
  const input = { orderId: 1, provider: 'mtn', expectedTotal: 100, expectedPhone: '233240000000', expectedEmail: 'customer@example.com', customerConsented: true };
  assert.equal(phonePaymentSchema.safeParse(input).success, true);
  for (const change of [{ customerConsented: false }, { provider: 'unknown' }, { expectedTotal: -1 }, { expectedPhone: '123' }, { orderId: 1.5 }, { amount: 1 }]) {
    assert.equal(phonePaymentSchema.safeParse({ ...input, ...change }).success, false);
  }
  const request = (origin, content = 'application/json') => new Request('https://shop.example/api/admin/orders/payment', { headers: { origin, 'content-type': content } });
  assert.equal(isSameOriginJson(request('https://shop.example')), true);
  assert.equal(isSameOriginJson(request('https://attacker.example')), false);
  assert.equal(isSameOriginJson(request('null')), false);
  assert.equal(isSameOriginJson(request('https://shop.example', 'text/plain')), false);
});

test('mobile charge uses server authentication, pesewas, GHS, and never retries a timeout', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.PAYSTACK_SECRET_KEY;
  process.env.PAYSTACK_SECRET_KEY = 'sk_test_fixture';
  let calls = 0;
  const input = { email: 'customer@example.com', amountPesewas: 12345, reference: 'RDX-IP-1-test', phone: '0240000000', provider: 'mtn' };
  try {
    globalThis.fetch = async (url, options) => {
      calls++;
      assert.equal(url, 'https://api.paystack.co/charge');
      assert.equal(options.headers.Authorization, 'Bearer sk_test_fixture');
      assert.deepEqual(JSON.parse(options.body), { email: input.email, amount: 12345, reference: input.reference, currency: 'GHS', mobile_money: { phone: input.phone, provider: 'mtn' } });
      return Response.json({ status: true, data: { reference: input.reference, status: 'pay_offline', display_text: 'Approve on phone' } });
    };
    assert.equal((await chargeMobileMoney(input)).status, 'pay_offline');
    globalThis.fetch = async () => { calls++; throw new DOMException('Timeout', 'AbortError'); };
    assert.equal((await chargeMobileMoney(input)).ok, false);
    assert.equal(calls, 2);
    for (const status of ['send_otp', 'send_pin', 'send_phone', 'send_birthday', 'send_address', 'failed', 'unknown']) {
      globalThis.fetch = async () => Response.json({ status: true, data: { reference: input.reference, status } });
      assert.equal((await chargeMobileMoney(input)).ok, false, status);
    }
    globalThis.fetch = async () => Response.json({ status: true, data: { reference: 'different', status: 'success' } });
    assert.equal((await chargeMobileMoney(input)).ok, false);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.PAYSTACK_SECRET_KEY;
    else process.env.PAYSTACK_SECRET_KEY = originalKey;
  }
});

test('database allows one claim, rejects stale totals, and locks initiated payment records', async () => {
  const db = new PGlite();
  try {
    await db.exec(`CREATE TABLE orders (
      id INTEGER PRIMARY KEY, source TEXT DEFAULT 'admin', payment_status TEXT DEFAULT 'unpaid',
      payment_reference TEXT, momo_number TEXT, payment_method TEXT DEFAULT 'COD', momo_network TEXT,
      status TEXT DEFAULT 'Pending', gateway_response TEXT, last_verified_at TIMESTAMPTZ,
      price NUMERIC DEFAULT 100, customer_phone TEXT DEFAULT '0240000000', customer_email TEXT DEFAULT 'customer@example.com',
      items JSONB DEFAULT '[]', paystack_transaction_id TEXT, order_number INTEGER
    ); INSERT INTO orders(id) VALUES (1), (2), (3);
    ${phonePaymentGuardSql}
    CREATE TRIGGER orders_phone_payment_guard BEFORE UPDATE OR DELETE ON orders
    FOR EACH ROW EXECUTE FUNCTION guard_phone_payment();`);
    const source = await readFile(new URL('../src/lib/catalog-db.ts', import.meta.url), 'utf8');
    const query = source.match(/export async function claimDbPhonePayment[\s\S]*?const rows = await sql`([\s\S]*?)`;/)[1];
    const claim = (changes = {}) => {
      const input = { orderId: 1, reference: 'RDX-IP-1-test', provider: 'mtn', expectedTotal: 100, customerPhone: '0240000000', expectedEmail: 'customer@example.com', ...changes };
      const values = [];
      const text = query.replace(/\$\{input\.(\w+)\}/g, (_, key) => { values.push(input[key]); return `$${values.length}`; });
      return db.query(text, values);
    };
    assert.equal((await claim({ expectedTotal: 1 })).rows.length, 0);
    assert.equal((await claim({ expectedEmail: 'changed@example.com' })).rows.length, 0);
    const attempts = await Promise.all([claim(), claim()]);
    assert.equal(attempts.reduce((sum, result) => sum + result.rows.length, 0), 1);
    for (const sql of [
      "UPDATE orders SET price=1 WHERE id=1", "UPDATE orders SET customer_phone='0200000000' WHERE id=1",
      "UPDATE orders SET payment_status='paid' WHERE id=1", "UPDATE orders SET status='Shipped' WHERE id=1",
      "UPDATE orders SET payment_reference=NULL WHERE id=1"
    ]) await assert.rejects(db.exec(sql));
    // Unpaid, so it may still be settled: kept for reconciliation.
    await assert.rejects(db.exec('DELETE FROM orders WHERE id=1'), /retained for reconciliation/);
    await db.exec("UPDATE orders SET payment_status='paid', paystack_transaction_id='123', status='Pending' WHERE id=1");
    await assert.rejects(db.exec("UPDATE orders SET payment_status='unpaid' WHERE id=1"));
    await db.exec("UPDATE orders SET payment_status='paid' WHERE id=2");
    assert.equal((await claim({ orderId: 2 })).rows.length, 0);
    await db.exec("UPDATE orders SET status='Cancelled' WHERE id=3");
    assert.equal((await claim({ orderId: 3 })).rows.length, 0);
  } finally { await db.close(); }
});


test('payment email is optional and falls back only to the configured admin address', () => {
  assert.equal(resolvePhonePaymentEmail('', 'admin@example.com'), 'admin@example.com');
  assert.equal(resolvePhonePaymentEmail('customer@example.com', 'admin@example.com'), 'customer@example.com');
  assert.equal(resolvePhonePaymentEmail('', 'invalid'), null);
  assert.equal(resolvePhonePaymentEmail('invalid', 'admin@example.com'), null);
});
