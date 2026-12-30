import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';

const state = globalThis[Symbol.for('redox.phoneRouteTest')] = {};
const moduleUrl = (body) => `data:text/javascript,${encodeURIComponent(`const s = globalThis[Symbol.for('redox.phoneRouteTest')]; ${body}`)}`;
const mocks = {
  'next/server': moduleUrl('export const NextResponse = { json: (body, options) => Response.json(body, options) };'),
  '@/lib/admin-auth': moduleUrl("export const requireStaff = async () => (s.authError ? { response: s.authError } : { staff: { id: 'owner', name: 'Main admin', isOwner: true, permissions: [] }, sessionId: 's' }); export const getAdminEmail = () => s.adminEmail;"),
  '@/lib/activity-db': moduleUrl('export const recordActivity = async () => {};'),
  '@/lib/db': moduleUrl('export const isDbConfigured = true;'),
  '@/lib/catalog-db': moduleUrl(`
    export const touchDbOrderVerification = async () => {};
    export const getDbOrderById = async () => s.order;
    export const claimDbPhonePayment = async (input) => {
      s.claims++; if (s.claimed) return undefined;
      s.claimed = true; return { ...s.order, paymentReference: input.reference };
    };
  `),
  '@/lib/paystack-server': moduleUrl(`
    export const isPaystackConfigured = () => true;
    export const chargeMobileMoney = async (input) => { s.charges.push(input); return s.result; };
  `),
  '@/lib/payment-service': moduleUrl(`export const settleOrderPayment = async (order) => {
    s.verifications++; return { order, message: 'Verification pending' };
  };`)
};
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  if (mocks[specifier]) return { url: mocks[specifier], shortCircuit: true };
  if (specifier.startsWith('@/')) return { url: new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, shortCircuit: true };
  return nextResolve(specifier, context);
} });
const { POST } = await import('../src/app/api/admin/orders/payment/route.ts');
hooks.deregister();

function reset() {
  Object.assign(state, {
    adminEmail: 'admin@example.com', authError: null, claimed: false, claims: 0, charges: [], verifications: 0,
    order: { id: 1, source: 'admin', customerPhone: '0240000000', customerEmail: 'customer@example.com', price: 100 },
    result: { ok: true, status: 'pay_offline', message: 'Approve on phone' }
  });
}
function request(patch = {}, origin = 'https://shop.example') {
  return new Request('https://shop.example/api/admin/orders/payment', {
    method: 'POST', headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ orderId: 1, provider: 'mtn', expectedTotal: 100, expectedPhone: '233240000000', expectedEmail: 'customer@example.com', customerConsented: true, ...patch })
  });
}

test('unauthorized and cross-origin requests never claim an order or contact Paystack', async () => {
  reset();
  state.authError = Response.json({ error: 'Unauthorized' }, { status: 401 });
  assert.equal((await POST(request())).status, 401);
  state.authError = null;
  assert.equal((await POST(request({}, 'https://attacker.example'))).status, 403);
  assert.equal((await POST(request({ amount: 1 }))).status, 400);
  assert.equal(state.claims, 0);
  assert.equal(state.charges.length, 0);
});

test('duplicate requests send one charge using saved email and amount', async () => {
  reset();
  const responses = await Promise.all([POST(request()), POST(request())]);
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 409]);
  assert.equal(state.charges.length, 1);
  assert.equal(state.charges[0].amountPesewas, 10000);
  assert.equal(state.charges[0].email, state.order.customerEmail);
  assert.equal(state.charges[0].phone, '0240000000');
  assert.match(state.charges[0].reference, /^RDX-IP-1-[a-f0-9]{32}$/);
  assert.equal(state.verifications, 0);
});

test('uncertain response retains its claim and immediate success still requires verification', async () => {
  reset();
  state.result = { ok: false, message: 'Gateway timeout' };
  assert.equal((await POST(request())).status, 502);
  assert.equal((await POST(request())).status, 409);
  assert.equal(state.charges.length, 1);
  reset();
  state.result = { ok: true, status: 'success' };
  assert.equal((await POST(request())).status, 200);
  assert.equal(state.verifications, 1);
});

test('existing unpaid orders use the admin email only when the customer email is blank', async () => {
  reset(); state.order.customerEmail = '';
  assert.equal((await POST(request({ expectedEmail: '' }))).status, 200);
  assert.equal(state.charges[0].email, 'admin@example.com');
  reset(); state.order.customerEmail = ''; state.adminEmail = 'invalid';
  assert.equal((await POST(request({ expectedEmail: '' }))).status, 503);
  assert.equal(state.claims, 0);
  assert.equal(state.charges.length, 0);
});
