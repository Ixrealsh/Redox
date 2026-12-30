import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import { registerHooks } from 'node:module';
import { adjudicatePayment, verifyPaystackSignature, isPaystackConfigured, PAYSTACK_SIGNATURE_HEADER } from '../src/lib/paystack-server.ts';

const state = globalThis[Symbol.for('redox.phoneSettlement')] = {
  adjudicatePayment, verifyPaystackSignature, isPaystackConfigured, PAYSTACK_SIGNATURE_HEADER
};
const mod = body => `data:text/javascript,${encodeURIComponent(`const s = globalThis[Symbol.for('redox.phoneSettlement')]; ${body}`)}`;
const mocks = {
  'next/server': mod('export const NextResponse = { json: (body, options) => Response.json(body, options) };'),
  '@/lib/paystack-server': mod(`
    export const adjudicatePayment = s.adjudicatePayment;
    export const verifyPaystackSignature = s.verifyPaystackSignature;
    export const isPaystackConfigured = s.isPaystackConfigured;
    export const PAYSTACK_SIGNATURE_HEADER = s.PAYSTACK_SIGNATURE_HEADER;
    export const verifyPaystackTransaction = async () => { s.verifications++; return s.verification; };
    export const initializePaystackTransaction = async () => { s.initializations++; throw new Error('Must not initialize'); };
    export const buildOrderMetadataFromOrder = () => ({});
    export const buildPaymentReference = () => 'new-reference';
  `),
  '@/lib/catalog-db': mod(`
    export const getDbOrderById = async () => s.order;
    export const findDbOrderByPaymentRef = async () => s.order;
    export const rebrandDbOrderReference = async () => { throw new Error('Must not rotate'); };
    export const markDbOrderPaid = async (id, input) => {
      if (s.order.paymentStatus === 'paid') return { transitioned: false, order: s.order };
      s.paid++; s.order = { ...s.order, paymentStatus: 'paid', amountPaid: input.amountPaid };
      return { transitioned: true, order: s.order };
    };
    export const markDbOrderUnsuccessful = async (id, input) => {
      s.failed++; s.order = { ...s.order, paymentStatus: input.status };
      return { transitioned: true, order: s.order };
    };
    export const markDbOrderRefunded = async () => {};
    export const touchDbOrderVerification = async () => {};
    export const claimDbOrderSms = async () => false;
    export const claimDbOrderAdminSms = async () => false;
    export const holdDbOrderSms = async () => {};
    export const postponeDbOrderSms = async () => {};
    export const releaseDbOrderSmsClaim = async () => {};
    export const claimDbOrderStockRelease = async () => { s.releases++; return undefined; };
    export const unclaimDbOrderStockRelease = async () => {};
    export const listDbOrdersAwaitingPayment = async () => [];
    export const listDbOrdersMissingSms = async () => [];
  `),
  '@/lib/order-pricing': mod('export const releaseOrderStock = async () => ({ failed: [], restored: [] });'),
  '@/lib/relay-dispatch': mod('export const queueRelayDispatch = () => {};'),
  '@/lib/sms': mod('export const sendOrderSms = async () => ({ sent: true }); export const sendTeamOrderSms = async () => 0;'),
  '@/lib/alerts': mod('export const alertTeam = () => {};'),
  '@/lib/admin-settings-db': mod('export const getShopSettings = async () => ({ smsTeam: "off" });'),
  '@/lib/staff-db': mod('export const listTeam = async () => [];'),
  '@/lib/rate-limit': mod('export const rateLimit = () => ({ allowed: true }); export const requestKey = () => "test";'),
  '@/lib/site-url': mod('export const resolveSiteUrl = () => "https://shop.example";')
};
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  if (mocks[specifier]) return { url: mocks[specifier], shortCircuit: true };
  if (specifier.startsWith('@/')) return { url: new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, shortCircuit: true };
  return nextResolve(specifier, context);
} });
const { settleOrderPayment } = await import('../src/lib/payment-service.ts');
const { POST: webhook } = await import('../src/app/api/paystack/webhook/route.ts');
const { POST: authorize } = await import('../src/app/api/checkout/authorize/route.ts');
hooks.deregister();

function reset(transaction = {}) {
  Object.assign(state, {
    verifications: 0, paid: 0, failed: 0, releases: 0, initializations: 0,
    order: { id: 1, paymentReference: 'RDX-IP-test', paymentMethod: 'PAYSTACK', source: 'admin',
      price: 100, paymentStatus: 'unpaid', createdAt: new Date().toISOString() },
    verification: { ok: true, transaction: { id: 123, reference: 'RDX-IP-test', status: 'success',
      currency: 'GHS', channel: 'mobile_money', amount: 10000, ...transaction } }
  });
}

test('server verification rejects mismatched reference, currency, channel, amount and missing transaction identity', async () => {
  for (const patch of [
    { reference: 'another-order' }, { currency: 'USD' }, { currency: undefined },
    { channel: 'card' }, { id: undefined }, { amount: 9999 }, { amount: '10000' },
    { amount: Infinity }, { amount: 10000.5 }, { amount: -10000 }
  ]) {
    reset(patch);
    assert.equal((await settleOrderPayment(state.order, { source: 'admin' })).outcome, 'mismatch');
    assert.equal(state.paid, 0);
    assert.equal(state.releases, 0);
  }
});

test('pending, declined, missing and unreachable transactions cannot mark an order paid', async () => {
  for (const status of ['pending', 'pay_offline', 'ongoing', 'failed', 'abandoned', 'reversed']) {
    reset({ status });
    await settleOrderPayment(state.order, { source: 'admin', allowStockRelease: false });
    assert.equal(state.paid, 0);
  }
  for (const reason of ['transaction_not_found', 'gateway_timeout', 'gateway_auth_failed']) {
    reset(); state.verification = { ok: false, reason, retryable: true };
    assert.equal((await settleOrderPayment(state.order, { source: 'sweep' })).outcome, 'unverifiable');
    assert.equal(state.failed, 0);
    assert.equal(state.releases, 0);
  }
});

test('concurrent confirmations settle a payment once and subsequent verification does not undo it', async () => {
  reset(); const original = state.order;
  await Promise.all(Array.from({ length: 8 }, () => settleOrderPayment(original, { source: 'webhook', skipSms: true })));
  assert.equal(state.paid, 1);
  state.verification = { ok: true, transaction: { status: 'failed' } };
  assert.equal((await settleOrderPayment(state.order, { source: 'admin' })).outcome, 'paid');
  assert.equal(state.failed, 0);
});

test('webhook rejects forged bodies, ignores claimed success without verification, and retries verification outages', async () => {
  const previous = process.env.PAYSTACK_SECRET_KEY;
  process.env.PAYSTACK_SECRET_KEY = 'sk_test_webhook_fixture';
  const body = JSON.stringify({ event: 'charge.success', data: { reference: 'RDX-IP-test', amount: 10000, status: 'success' } });
  const signature = crypto.createHmac('sha512', process.env.PAYSTACK_SECRET_KEY).update(body).digest('hex');
  const request = (text = body, sig = signature) => new Request('https://shop.example/api/paystack/webhook', {
    method: 'POST', headers: { 'x-paystack-signature': sig }, body: text
  });
  try {
    reset();
    assert.equal((await webhook(request(body, 'invalid'))).status, 401);
    assert.equal((await webhook(request(body + ' '))).status, 401);
    assert.equal(state.verifications, 0);
    reset({ status: 'pending' });
    assert.equal((await webhook(request())).status, 200);
    assert.equal(state.paid, 0);
    reset(); state.verification = { ok: false, reason: 'gateway_timeout', retryable: true };
    assert.equal((await webhook(request())).status, 503);
    assert.equal(state.paid, 0);
    reset();
    await webhook(request()); await webhook(request());
    assert.equal(state.paid, 1);
  } finally {
    if (previous === undefined) delete process.env.PAYSTACK_SECRET_KEY;
    else process.env.PAYSTACK_SECRET_KEY = previous;
  }
});

test('public hosted checkout cannot initiate or rotate an admin phone payment', async () => {
  reset();
  const response = await authorize(new Request('https://shop.example/api/checkout/authorize', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reference: 'RDX-IP-test' })
  }));
  assert.equal(response.status, 409);
  assert.equal(state.initializations, 0);
});
