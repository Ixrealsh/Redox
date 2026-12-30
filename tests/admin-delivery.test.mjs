import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { adminOrderSchema, adminOrderEditSchema } from '../src/lib/order-schema.ts';
import { normalizeDeliverySettings } from '../src/lib/delivery.ts';
import { buildRelayDeliveryBody } from '../src/lib/relay-shared.ts';

const base = {
  items: [{ productSlug: 'tee', color: 'Black', size: 'M', quantity: 1 }],
  customerName: 'Ama Owusu', customerPhone: '0240000000',
  shippingAddress: 'Behind the Methodist church', shippingCity: 'Greater Accra',
  deliveryMode: 'relay', relayArea: 'East Legon', relayDigital: 'ga-123-4567',
  deliveryMethod: 'standard', expectedDeliveryFee: 34,
  paidNow: true, paymentMethod: 'CASH', clientRequestId: 'admin-delivery-test'
};

test('manual creation requires a delivery choice and complete recipient details', () => {
  assert.ok(adminOrderSchema.safeParse(base).success);
  for (const patch of [
    { deliveryMode: undefined }, { expectedDeliveryFee: undefined },
    { customerName: '' }, { customerPhone: '' }, { shippingAddress: '' },
    { relayArea: undefined }, { relayDigital: 'not a GPS address' },
    { deliveryLocationId: 'kumasi' }, { deliveryMode: 'pickup' }
  ]) assert.equal(adminOrderSchema.safeParse({ ...base, ...patch }).success, false, JSON.stringify(patch));

  assert.ok(adminOrderSchema.safeParse({
    ...base, deliveryMode: 'pickup', expectedDeliveryFee: 0,
    customerName: '', customerPhone: '', shippingAddress: '', shippingCity: '',
    relayArea: undefined, relayDigital: undefined
  }).success, 'explicit collection still accepts a walk-in without contact details');
  assert.ok(adminOrderEditSchema.safeParse({ ...base, deliveryMode: undefined }).success,
    'existing order edits do not require a new delivery selection');
});

test('outside Accra delivery requires an eligible region, station and standard speed', () => {
  const station = { ...base, deliveryMode: 'outside-accra', relayArea: undefined, relayDigital: undefined,
    shippingCity: 'Ashanti', shippingAddress: 'VIP Station, Kumasi', expectedDeliveryFee: 10 };
  assert.ok(adminOrderSchema.safeParse(station).success);
  for (const patch of [{ shippingCity: 'Greater Accra' }, { shippingCity: 'Unknown' }, { shippingAddress: '' }, { deliveryMethod: 'urgent' }]) {
    assert.equal(adminOrderSchema.safeParse({ ...station, ...patch }).success, false);
  }
});

// Exercise the real route and checkout delivery resolver with in-memory boundaries.
// No database, SMS, or live rider booking is used by these tests.
const key = Symbol.for('redox.adminDeliveryTest');
const state = globalThis[key] = {};
const mockModule = (exports) => `data:text/javascript,${encodeURIComponent(`const s = globalThis[Symbol.for('redox.adminDeliveryTest')];\n${exports}`)}`;
const mocks = {
  'next/server': mockModule('export const NextResponse = { json: (data, init) => Response.json(data, init) };'),
  '@/lib/admin-auth': mockModule("export const requireStaff = async () => (s.authError ? { response: s.authError } : { staff: { id: 'owner', name: 'Main admin', isOwner: true, permissions: [] }, sessionId: 's' }); export const getAdminEmail = () => s.adminEmail;"),
  '@/lib/activity-db': mockModule('export const recordActivity = async () => {};'),
  '@/lib/paystack-server': mockModule(`
    export const isPaystackConfigured = () => s.gatewayConfigured;
    export const chargeMobileMoney = async (input) => {
      s.charges.push(input); if (s.chargeError) throw s.chargeError; return s.chargeResponse;
    };
  `),
  '@/lib/db': mockModule('export const isDbConfigured = true; export const sql = async () => [];'),
  '@/lib/catalog-db': mockModule(`
    export const findDbOrdersByCustomerName = async (name) => { s.nameSearch = name; return s.nameMatches || []; };
    export const getDbOrderById = async () => s.existing;
    export const getDbOrderByPublicReference = async (reference) => { s.referenceSearch = reference; return s.existing; };
    export const touchDbOrderVerification = async () => {};
    export const findDbOrderByClientRequestId = async () => s.existing;
    export const createDbOrderWithStock = async (order) => {
      if (s.enforceUnique && s.existing) throw Object.assign(new Error('duplicate key'), { code: '23505' });
      s.saved.push(order); const saved = { ...order, id: 42 };
      if (s.enforceUnique) s.existing = saved;
      return saved;
    };
  `),
  '@/lib/order-pricing': mockModule(`export const priceOrderDraft = async () => ({ ok: true, draft: {
    subtotal: 100, items: [{ productId: 'tee', productSlug: 'tee', productName: 'Tee', color: 'Black', size: 'M', quantity: 1, unitPrice: 100, lineTotal: 100 }],
    totalQuantity: 1, summaryColor: 'Black', summarySize: 'M', lines: []
  }});`),
  '@/lib/payment-service': mockModule('export const notifyOrderOnce = async () => { s.sms++; return true; }; export const settleOrderPayment = async (order) => { s.settlements++; return { order, message: "Payment verification pending" }; };'),
  '@/lib/delivery-settings-db': mockModule('export const getDeliverySettings = async () => s.settings;'),
  '@/lib/discounts-db': mockModule('export const offerById = async () => ({ error: "No discounts here." });'),
  '@/lib/relay-dispatch': mockModule('export const queueRelayDispatch = (order) => s.queued.push(order);'),
  '@/lib/relay': mockModule(`
    export const isRelayConfigured = () => true;
    export class RelayError extends Error {}
    export const forgetRelayCatalog = () => {};
    export const getRelayLandmarks = async () => ({ landmarks: s.landmarks, attribution: '' });
    export const getRelayFulfilment = async () => ({ doorstep: true, points: [] });
    export const quoteRelay = async (input) => {
      s.quotes.push(input);
      if (s.quoteError) throw s.quoteError;
      return { area: input.area, price: s.price + (input.urgent ? 15 : 0), zone: 'zone2', minutes: 52 };
    };
  `)
};
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  if (mocks[specifier]) return { url: mocks[specifier], shortCircuit: true };
  if (specifier.startsWith('@/')) return nextResolve(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, context);
  return nextResolve(specifier, context);
} });
const { POST } = await import('../src/app/api/admin/orders/create/route.ts');
const { POST: botOrder, GET: botLookup } = await import('../src/app/api/integrations/orders/route.ts');
const { signBotQuote } = await import('../src/lib/bot-integration.ts');
hooks.deregister();

function reset() {
  Object.assign(state, { adminEmail: 'admin@example.com', gatewayConfigured: true, charges: [], chargeError: null,
    chargeResponse: { ok: true, status: 'pay_offline', message: 'Approve on phone' }, settlements: 0, enforceUnique: false,
    authError: null, existing: null, saved: [], queued: [], quotes: [], sms: 0, price: 34, quoteError: null, landmarks: [],
    settings: normalizeDeliverySettings({ otherDeliveryEnabled: true, relay: { enabled: true, urgent: true, autoDispatch: true },
      locations: [{ id: 'kumasi', name: 'Kumasi', region: 'Ashanti', fee: 20 }] }) });
}
async function create(patch = {}) {
  return POST(new Request('http://localhost/api/admin/orders/create', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://localhost' }, body: JSON.stringify({ ...base, ...patch }) }));
}

const momo = { paidNow: false, paymentMethod: 'MOMO', customerEmail: '',
  phonePayment: { provider: 'mtn', expectedTotal: 134, customerConsented: true } };

test('creation sends MoMo directly, keeps email optional, and defers receipt and fulfilment until verified', async () => {
  reset();
  const response = await create({ ...momo, sendSmsNow: true });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.order.paymentStatus, 'unpaid');
  assert.equal(body.order.status, 'Awaiting Payment');
  assert.equal(body.order.paymentMethod, 'PAYSTACK');
  assert.equal(body.order.customerEmail, '', 'fallback is not presented as the customer email');
  assert.equal(body.order.smsDeferred, false, 'receipt is eligible after payment');
  assert.equal(state.sms, 0);
  assert.equal(state.queued.length, 0);
  assert.equal(state.charges.length, 1);
  assert.equal(state.charges[0].amountPesewas, 13400);
  assert.equal(state.charges[0].email, 'admin@example.com');
  assert.equal(state.charges[0].reference, state.saved[0].paymentReference);
  assert.match(body.order.paymentReference, /^RDX-IP-[a-f0-9]{32}$/);
});

test('customer email wins and all networks map to the server charge', async () => {
  for (const provider of ['mtn', 'atl', 'vod']) {
    reset();
    assert.equal((await create({ ...momo, customerEmail: 'customer@example.com',
      phonePayment: { ...momo.phonePayment, provider } })).status, 200);
    assert.equal(state.charges[0].provider, provider);
    assert.equal(state.charges[0].email, 'customer@example.com');
  }
});

test('stale prices, contradictory payment states, missing consent and incomplete phones never charge', async () => {
  for (const patch of [
    { phonePayment: { ...momo.phonePayment, expectedTotal: 133 } },
    { paidNow: true }, { paymentMethod: 'CASH' }, { fulfilmentStatus: 'Delivered' },
    { customerPhone: '' }, { customerEmail: 'bad' },
    { phonePayment: { ...momo.phonePayment, customerConsented: false } },
    { phonePayment: { ...momo.phonePayment, provider: 'evil' } },
    { phonePayment: { ...momo.phonePayment, email: 'attacker@example.com' } }
  ]) {
    reset();
    assert.ok([400, 409].includes((await create({ ...momo, ...patch })).status));
    assert.equal(state.saved.length, 0);
    assert.equal(state.charges.length, 0);
  }
});

test('missing gateway or invalid admin email fails before saving; optional email needs no new configuration', async () => {
  reset(); state.gatewayConfigured = false;
  assert.equal((await create(momo)).status, 503);
  assert.equal(state.saved.length, 0);
  reset(); state.adminEmail = 'invalid';
  assert.equal((await create(momo)).status, 503);
  assert.equal(state.saved.length, 0);
  assert.equal((await create({ ...momo, customerEmail: 'customer@example.com' })).status, 200);
});

test('concurrent create submissions and lost provider responses cannot send a second payment request', async () => {
  reset(); state.enforceUnique = true;
  const responses = await Promise.all([create(momo), create(momo), create(momo)]);
  assert.deepEqual(responses.map(r => r.status), [200, 200, 200]);
  assert.equal(state.saved.length, 1);
  assert.equal(state.charges.length, 1);
  reset(); state.enforceUnique = true; state.chargeError = new Error('Provider response lost');
  const first = await (await create(momo)).json();
  assert.equal(first.success, true, 'saved order remains visible after an uncertain payment');
  assert.equal(first.paymentRequestAccepted, false);
  assert.equal(first.order.paymentStatus, 'unpaid');
  const retry = await (await create(momo)).json();
  assert.equal(retry.duplicate, true);
  assert.equal(state.charges.length, 1);
});

test('manual cash, bank and received MoMo remain available without sending a phone request', async () => {
  for (const paymentMethod of ['CASH', 'BANK', 'MOMO']) {
    reset();
    const body = await (await create({ paidNow: true, paymentMethod })).json();
    assert.equal(body.order.paymentStatus, 'paid');
    assert.equal(body.order.paymentMethod, paymentMethod);
    assert.equal(state.charges.length, 0);
  }
});

test('order creation rejects unauthenticated and cross-origin payment requests', async () => {
  reset(); state.authError = Response.json({}, { status: 401 });
  assert.equal((await create(momo)).status, 401);
  reset();
  const request = new Request('https://shop.example/api/admin/orders/create', {
    method: 'POST', headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...base, ...momo })
  });
  assert.equal((await POST(request)).status, 403);
  assert.equal(state.saved.length, 0);
  assert.equal(state.charges.length, 0);
});

test('manual Relay orders persist the live quote and dispatch-ready recipient; discounts include delivery', async () => {
  reset();
  const response = await create({ extras: [{ label: 'Printing', amount: 10 }], discountType: 'percent', discountValue: 10 });
  assert.equal(response.status, 200);
  const { order } = await response.json();
  assert.equal(order.deliveryMethod, 'relay');
  assert.equal(order.deliveryFee, 34);
  assert.equal(order.price, 129.6);
  assert.equal(order.amountPaid, 129.6);
  assert.equal(order.shippingCity, 'East Legon, Greater Accra');
  assert.deepEqual(order.relay, { area: 'East Legon', digital: 'GA-123-4567', urgent: false, quotedPrice: 34, zone: 'zone2', minutes: 52 });
  assert.equal(state.queued[0].paymentStatus, 'paid');
  const booking = buildRelayDeliveryBody(order);
  assert.equal(booking.dropoff.landmark, base.shippingAddress);
  assert.equal(booking.customer.phone, base.customerPhone);
  assert.equal(booking.collect, 0);
  assert.match(booking.note, /Payment confirmed/);
});

test('a landmark on a manual order must be one Relay lists, and is priced to its spot', async () => {
  const landmark = { name: 'A&C Mall', lat: 5.6411, lng: -0.1522 };
  reset();
  let response = await create({ relayLandmark: landmark });
  assert.equal(response.status, 400, 'a spot Relay does not list is refused');
  assert.equal(state.saved.length, 0);

  reset();
  state.landmarks = [{ ...landmark, kind: 'mall', price: 34, minutes: 40 }];
  response = await create({ relayLandmark: landmark, shippingAddress: 'Near A&C Mall. Blue gate' });
  assert.equal(response.status, 200);
  const { order } = await response.json();
  assert.deepEqual(state.quotes[0], { area: 'East Legon', lat: 5.6411, lng: -0.1522, urgent: false });
  assert.deepEqual(order.relay.landmark, landmark);
  assert.equal(buildRelayDeliveryBody(order).dropoff.lat, 5.6411);
});

test('unpaid express orders retain delivery for dispatch after payment', async () => {
  reset();
  const response = await create({ paidNow: false, paymentMethod: 'COD', deliveryMethod: 'urgent', expectedDeliveryFee: 49 });
  assert.equal(response.status, 200);
  const { order } = await response.json();
  assert.equal(order.relay.urgent, true);
  assert.equal(order.deliveryFee, 49);
  assert.equal(order.price, 149);
  assert.equal(order.paymentStatus, 'unpaid');
  assert.equal(order.stockReserved, false);
  assert.equal(state.queued[0].paymentStatus, 'unpaid', 'dispatch queue receives the unpaid status and defers booking');
});

test('price changes, disabled Relay and quote failures never save or dispatch an order', async () => {
  reset();
  state.price = 40;
  let response = await create();
  assert.equal(response.status, 409);
  assert.equal((await response.json()).deliveryFee, 40);
  assert.equal(state.saved.length, 0);
  assert.equal(state.queued.length, 0);
  response = await create({ expectedDeliveryFee: 40 });
  assert.equal(response.status, 200);
  assert.equal(state.saved[0].price, 140);

  reset();
  state.settings.relay.enabled = false;
  response = await create();
  assert.equal(response.status, 409);
  assert.equal((await response.json()).code, 'relay_unavailable');
  assert.equal(state.saved.length, 0);

  reset();
  state.quoteError = new Error('Relay offline');
  response = await create();
  assert.equal(response.status, 503);
  assert.equal(state.saved.length, 0);
  assert.equal(state.queued.length, 0);
});

test('station, listed delivery and collection use their own server prices', async () => {
  for (const [patch, method, fee] of [
    [{ deliveryMode: 'outside-accra', shippingCity: 'Ashanti', expectedDeliveryFee: 10 }, 'station', 10],
    [{ deliveryMode: 'standard', deliveryLocationId: 'kumasi', expectedDeliveryFee: 20 }, 'location', 20],
    [{ deliveryMode: 'pickup', customerName: '', customerPhone: '', shippingAddress: '', shippingCity: '', expectedDeliveryFee: 0 }, 'none', 0]
  ]) {
    reset();
    const response = await create({ relayArea: undefined, relayDigital: undefined, ...patch });
    assert.equal(response.status, 200);
    const { order } = await response.json();
    assert.equal(order.deliveryMethod, method);
    assert.equal(order.deliveryFee, fee);
    assert.equal(order.price, 100 + fee);
    assert.equal(order.relay, undefined);
    assert.equal(state.quotes.length, 0);
  }
});

test('retries return the saved order without quoting, saving or dispatching twice', async () => {
  reset();
  state.existing = { ...base, id: 42, smsSent: false };
  const response = await create();
  assert.equal(response.status, 200);
  assert.equal((await response.json()).duplicate, true);
  assert.equal(state.quotes.length, 0);
  assert.equal(state.saved.length, 0);
  assert.equal(state.queued.length, 0);
});


function botRequest(body, secret = process.env.STORE_BOT_SECRET) {
  if (body.action === 'preview' && body.order?.deliveryMode !== 'pickup' && body.locationConfirmed !== false) body = { ...body, locationConfirmed: true, locationToken: signBotQuote({ kind: 'location', location: { town: 'East Legon', city: 'Accra', region: 'Greater Accra', deliveryMode: 'relay', relayArea: 'East Legon' }, expires: Date.now() + 60000 }) };
  return new Request('https://store.example/api/integrations/orders', { method: 'POST', headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
}
test('Telegram order previews require separate secret, signed details and both confirmations', async () => {
  reset(); process.env.STORE_BOT_SECRET = 'b'.repeat(40);
  assert.equal((await botOrder(botRequest({ action: 'preview', order: base }, 'wrong'))).status, 401);
  const preview = await (await botOrder(botRequest({ action: 'preview', order: { ...base, allowOutOfStock: true, sendSmsNow: true } }))).json();
  assert.equal(preview.total, 134); assert.equal(preview.input.allowOutOfStock, false); assert.equal(preview.input.sendSmsNow, undefined);
  assert.equal(state.saved.length, 0);
  const confirmation = { action: 'confirm', token: preview.token, customerConfirmed: true, paymentReceived: true, sendSmsNow: true };
  assert.equal((await botOrder(botRequest({ ...confirmation, paymentReceived: false }))).status, 400);
  assert.equal((await botOrder(botRequest({ ...confirmation, token: preview.token + 'bad' }))).status, 400);
  const expired = signBotQuote({ input: preview.input, total: 134, expires: Date.now() - 1000 });
  assert.equal((await botOrder(botRequest({ ...confirmation, token: expired }))).status, 400);
  assert.equal(state.saved.length, 0);
  state.enforceUnique = true;
  assert.equal((await botOrder(botRequest(confirmation))).status, 200);
  assert.equal((await botOrder(botRequest(confirmation))).status, 200);
  assert.equal(state.saved.length, 1); assert.equal(state.saved[0].paymentStatus, 'paid'); assert.equal(state.sms, 1);
});
test('Telegram confirmation refuses changed totals and delivery fees before saving', async () => {
  reset(); process.env.STORE_BOT_SECRET = 'b'.repeat(40);
  const preview = await (await botOrder(botRequest({ action: 'preview', order: base }))).json();
  state.price = 50;
  assert.equal((await botOrder(botRequest({ action: 'confirm', token: preview.token, customerConfirmed: true, paymentReceived: true, sendSmsNow: true }))).status, 409);
  state.price = 34;
  const wrongTotal = signBotQuote({ input: preview.input, total: 100, expires: Date.now() + 60000 });
  assert.equal((await botOrder(botRequest({ action: 'confirm', token: wrongTotal, customerConfirmed: true, paymentReceived: true, sendSmsNow: true }))).status, 409);
  assert.equal(state.saved.length, 0);
});


test('bot order lookups support IDs and names without guessing ambiguous customers', async () => {
  reset(); process.env.STORE_BOT_SECRET = 'b'.repeat(40);
  const lookup = (query, secret = process.env.STORE_BOT_SECRET) => botLookup(new Request(`https://store.example/api/integrations/orders?${query}`, { headers: { authorization: `Bearer ${secret}` } }));
  assert.equal((await lookup('name=Ama', 'wrong')).status, 401);
  assert.equal((await lookup('name=A')).status, 400);
  assert.equal((await lookup('name=Ama&reference=42')).status, 400);
  state.existing = { ...base, id: 42, orderNumber: 'RD-42', status: 'Processing', paymentStatus: 'paid', price: 134 };
  const one = await (await lookup('reference=42')).json();
  assert.equal(state.referenceSearch, 'RD-42'); assert.equal(one.order.orderNumber, 'RD-42');
  state.nameMatches = [state.existing];
  assert.equal((await (await lookup('name=Ama')).json()).order.id, 42);
  state.nameMatches = Array.from({ length: 6 }, (_, i) => ({ ...state.existing, id: 42+i, customerName: 'Ama', customerPhone: 'private' }));
  const many = await (await lookup('name=Ama')).json();
  assert.equal(many.matches.length, 5); assert.equal(many.hasMore, true);
  assert.equal('customerPhone' in many.matches[0], false); assert.equal('order' in many, false);
  state.nameMatches = [];
  assert.equal((await lookup('name=Missing')).status, 404);
});


test('bot delivery preview requires confirmed location and uses signed canonical destination', async () => {
  reset(); process.env.STORE_BOT_SECRET = 'b'.repeat(40);
  const denied = await botOrder(botRequest({ action: 'preview', order: base, locationConfirmed: false }));
  assert.equal(denied.status, 400); assert.equal((await denied.json()).code, 'location_required');
  const preview = await (await botOrder(botRequest({ action: 'preview', order: { ...base, shippingCity: 'Wrong region', relayArea: 'Typo place' } }))).json();
  assert.equal(preview.destination.town, 'East Legon');
  assert.equal(preview.input.shippingCity, 'Greater Accra');
  assert.equal(preview.input.relayArea, 'East Legon');
  assert.match(preview.input.shippingAddress, /East Legon, Accra/);
  assert.equal(state.saved.length, 0);
  assert.equal((await botOrder(botRequest({ action: 'preview', order: { ...base, shippingAddress: '' } }))).status, 400);
});

test('pickup may skip SMS, and a duplicate cannot reverse that choice', async () => {
  reset(); process.env.STORE_BOT_SECRET = 'b'.repeat(40);
  const order = { ...base, deliveryMode: 'pickup', expectedDeliveryFee: 0, relayArea: undefined, relayDigital: undefined, customerPhone: '' };
  const preview = await (await botOrder(botRequest({ action: 'preview', order }))).json();
  assert.equal(preview.smsChoice, true);
  const confirm = { action: 'confirm', token: preview.token, customerConfirmed: true, paymentReceived: true };
  assert.equal((await botOrder(botRequest(confirm))).status, 400);
  assert.equal((await botOrder(botRequest({ ...confirm, sendSmsNow: true }))).status, 400);
  assert.equal((await botOrder(botRequest({ ...confirm, sendSmsNow: false }))).status, 200);
  assert.equal(state.saved[0].smsDeferred, true);
  assert.equal(state.sms, 0);
  reset(); state.enforceUnique = true;
  const delivery = await (await botOrder(botRequest({ action: 'preview', order: base }))).json();
  for (const sendSmsNow of [false, true]) {
    const response = await botOrder(botRequest({ ...confirm, token: delivery.token, sendSmsNow }));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).smsDeferred, true);
  }
  assert.equal(state.saved.length, 1);
  assert.equal(state.sms, 0);
});
