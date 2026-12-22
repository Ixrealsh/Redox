import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

/**
 * The booking flow end to end: the real client, checkout pricing and dispatcher,
 * against a stand-in Relay and an in-memory order. Nothing leaves this process.
 */
const key = Symbol.for('redox.relayDispatchTest');
const state = globalThis[key] = {};
const mockModule = (exports) => `data:text/javascript,${encodeURIComponent(`const s = globalThis[Symbol.for('redox.relayDispatchTest')];\n${exports}`)}`;
const mocks = {
  'next/server': mockModule('export const after = (task) => { s.after.push(task()); };'),
  '@/lib/delivery-settings-db': mockModule('export const getDeliverySettings = async () => s.settings;'),
  '@/lib/catalog-db': mockModule(`
    const copy = (value) => structuredClone(value);
    export const getDbOrderById = async (id) => (s.order?.id === id ? copy(s.order) : null);
    export const getDbOrderByNumber = async (number) => (s.order?.orderNumber === 'RD-' + number ? copy(s.order) : null);
    export const setDbOrderStatus = async (id, status) => { s.order.status = status; return copy(s.order); };
    export const updateDbOrderRelay = async (id, patch, guard) => {
      const have = s.order.relay;
      if (guard?.deliveryId && have.deliveryId && have.deliveryId !== guard.deliveryId) return null;
      if (guard?.updatedAt && have.updatedAt && have.updatedAt > guard.updatedAt) return null;
      s.order.relay = { ...have, ...patch };
      return copy(s.order);
    };
    export const listDbActiveRelayOrders = async () => [];
    export const listDbRelayOrdersToDispatch = async () => [];
  `)
};
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  if (mocks[specifier]) return { url: mocks[specifier], shortCircuit: true };
  if (specifier.startsWith('@/')) return nextResolve(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, context);
  return nextResolve(specifier, context);
} });
const { dispatchRelayForOrder, queueRelayDispatch, syncRelayOrder, cancelRelayForOrder, handleRelayStatusUpdate } = await import('../src/lib/relay-dispatch.ts');
const { quoteDeliveryForCheckout } = await import('../src/lib/checkout-delivery.ts');
const { getRelayLandmarks, forgetRelayCatalog } = await import('../src/lib/relay.ts');
const { normalizeDeliverySettings } = await import('../src/lib/delivery.ts');
hooks.deregister();

const POINT = {
  id: 'pt_osu', name: 'Osu Station', area: 'Osu', address: '12 Oxford St', hours: 'Mon–Sat 8am–7pm',
  fee_pesewas: 750, hold_hours: 72, paused: false, version: 'v1'
};
const MALL = { name: 'A&C Mall', kind: 'mall', lat: 5.6411, lng: -0.1522, price: 36, duration_min: 40 };

const refuse = (status, code, message) => Response.json({ error: { code, message } }, { status });

/** Relay, as far as a shop can tell. */
async function fakeRelay(input, init = {}) {
  const url = new URL(input);
  const path = url.pathname.replace('/api/v1', '');
  const method = init.method || 'GET';
  const body = init.body ? JSON.parse(init.body) : undefined;
  const idempotencyKey = init.headers?.['Idempotency-Key'];
  state.calls.push({ path, method, body, key: idempotencyKey });
  const relay = state.relay;
  if (relay.down) throw new TypeError('fetch failed');

  if (path === '/quote') {
    return Response.json({ price: relay.price + (body.urgent ? 15 : 0), zone: 'zone2', duration_min: 52, dropoff: { area: body.dropoff.area } });
  }
  if (path === '/landmarks') {
    return relay.landmarks ? Response.json({ area: url.searchParams.get('area'), landmarks: relay.landmarks, attribution: '© OSM' }) : refuse(404, 'not_found', 'No such endpoint.');
  }
  if (path === '/fulfillment-options') return Response.json({ express: relay.doorstep, collection: relay.points });
  if (path === '/deliveries' && method === 'POST') {
    const made = relay.made.get(idempotencyKey);
    if (made) {
      return made.body === init.body ? Response.json(made.record) : refuse(409, 'idempotency_mismatch', 'That key was used for a different delivery.');
    }
    const price = relay.price + (body.urgent ? 15 : 0);
    if (body.expected_price !== undefined && body.expected_price !== price) return refuse(409, 'express_price_changed', 'The delivery price changed.');
    const record = { id: `dl_${relay.made.size + 1}`, ref: `DL-${1000 + relay.made.size + 1}`, order_ref: body.order_ref, status: 'received', test: true, price, updated_at: '2026-12-12T10:00:00.000Z' };
    relay.made.set(idempotencyKey, { body: init.body, record });
    if (relay.loseAnswer) { relay.loseAnswer = false; throw new TypeError('socket closed'); }
    return Response.json(record, { status: 201 });
  }
  if (path === '/deliveries') return Response.json({ data: [...relay.made.values()].map((made) => made.record).filter((record) => record.order_ref === url.searchParams.get('order_ref')).reverse(), has_more: false, next: null });
  if (path === '/collections' && method === 'POST') {
    const point = relay.points.find((candidate) => candidate.id === body.point_id);
    if (!point) return refuse(409, 'pickup_point_unavailable', 'That pickup point is closed.');
    if (point.version !== body.point_version) return refuse(409, 'pickup_point_changed', 'The pickup point changed.');
    if (point.fee_pesewas !== body.expected_fee_pesewas) return refuse(409, 'pickup_price_changed', 'The pickup fee changed.');
    relay.collection = { id: 'cp_1', order_ref: body.order_ref, status: 'awaiting_point', test: false, price: point.fee_pesewas / 100, tracking_url: 'https://track.shabs.dev/collect/tok', ready_at: null, collect_by: null };
    return Response.json(relay.collection, { status: 201 });
  }
  if (path === '/collections/cp_1') return Response.json(relay.collection);
  return refuse(404, 'not_found', 'No such endpoint.');
}

const realFetch = globalThis.fetch;
process.env.RELAY_API_KEY = 'dsp_test_not_a_real_key';
process.env.RELAY_API_URL = 'https://relay.invalid/api/v1';
globalThis.fetch = fakeRelay;
console.error = () => {};
console.info = () => {};
test.after(() => { globalThis.fetch = realFetch; });

const quoteInput = { shippingCity: 'Greater Accra', relayArea: 'East Legon', customerPhone: '0244102290' };

function reset(order = {}) {
  forgetRelayCatalog();
  Object.assign(state, {
    after: [], calls: [],
    settings: normalizeDeliverySettings({}),
    relay: { price: 34, doorstep: true, points: [{ ...POINT }], landmarks: [{ ...MALL }], made: new Map(), collection: null },
    order: {
      id: 1042, orderNumber: 'RD-1042', customerName: 'Ama Owusu', customerPhone: '0244102290', shippingAddress: 'Behind the church', totalQuantity: 1,
      items: [{ productName: 'Heavy Tee', color: 'Black', size: 'L', quantity: 1 }],
      deliveryMethod: 'relay', deliveryFee: 34, paymentStatus: 'paid', status: 'Pending',
      relay: { area: 'East Legon', urgent: false, quotedPrice: 34 }, ...order
    }
  });
}
const pickupOrder = () => {
  const { fee_pesewas, hold_hours, paused, ...point } = POINT;
  return { deliveryMethod: 'relay-pickup', deliveryFee: 7.5, relay: { area: 'Osu', urgent: false, quotedPrice: 7.5, pickup: { ...point, fee: 7.5, holdHours: 72 } } };
};
const bookings = () => state.calls.filter((call) => call.method === 'POST' && (call.path === '/deliveries' || call.path === '/collections'));

test('a paid order books one rider, at the price the customer paid, however often it is asked', async () => {
  reset();
  queueRelayDispatch(state.order);
  await Promise.all(state.after);
  assert.equal(state.order.relay.deliveryId, 'dl_1');
  assert.equal(state.order.status, 'Pending', 'booked, but stays Pending until a rider is assigned');
  assert.equal(bookings()[0].body.expected_price, 34);
  const again = await dispatchRelayForOrder(1042);
  assert.equal(again.ok, true);
  assert.equal(bookings().length, 1);
});

test('when Relay costs more than the customer paid, nothing is booked until the shop agrees to that price', async () => {
  reset();
  state.relay.price = 40;
  const refused = await dispatchRelayForOrder(1042);
  assert.equal(refused.ok, false);
  assert.match(refused.message, /GH₵40\.00.*GH₵34\.00/);
  assert.equal(state.order.relay.deliveryId, undefined);
  assert.equal(state.order.relay.errorCode, 'express_price_changed');
  assert.equal(state.order.relay.newPrice, 40);

  // It moved again between the admin reading 40 and pressing the button.
  state.relay.price = 45;
  assert.equal((await dispatchRelayForOrder(1042, { acceptPrice: 40 })).ok, false);
  assert.equal(state.relay.made.size, 0, 'never booked at a price nobody agreed to');
  assert.equal(state.order.relay.newPrice, 45);

  const booked = await dispatchRelayForOrder(1042, { acceptPrice: 45 });
  assert.equal(booked.ok, true);
  assert.equal(state.order.relay.price, 45);
  assert.equal(state.order.relay.quotedPrice, 34, 'what the customer paid is not rewritten');
  assert.equal(state.order.relay.error, null);
  assert.equal(state.order.relay.newPrice, null);
});

test('when Relay got cheaper the rider is booked without asking anyone', async () => {
  reset();
  state.relay.price = 30;
  const result = await dispatchRelayForOrder(1042);
  assert.equal(result.ok, true);
  assert.equal(state.order.relay.price, 30);
  assert.equal(state.order.relay.acceptedPrice, 30);
});

test('a booking whose answer was lost is found again, never made twice', async () => {
  reset();
  state.relay.loseAnswer = true;
  assert.equal((await dispatchRelayForOrder(1042)).ok, false);
  assert.equal(state.order.relay.deliveryId, undefined);
  // The address was corrected in between, so the same key now carries different details.
  state.order.shippingAddress = 'Behind the church, black gate';
  const retry = await dispatchRelayForOrder(1042);
  assert.equal(retry.ok, true);
  assert.equal(state.order.relay.deliveryId, 'dl_1');
  assert.equal(state.relay.made.size, 1);
});

test('unpaid, cancelled and non-Relay orders are never booked', async () => {
  for (const patch of [{ paymentStatus: 'unpaid' }, { status: 'Cancelled' }, { deliveryMethod: 'location' }]) {
    reset(patch);
    assert.equal((await dispatchRelayForOrder(1042)).ok, false);
    assert.equal(state.calls.length, 0);
  }
});

test('a pickup order is booked at its point, then followed until it is collected', async () => {
  reset(pickupOrder());
  const booked = await dispatchRelayForOrder(1042);
  assert.equal(booked.ok, true);
  assert.deepEqual([bookings()[0].path, bookings()[0].key], ['/collections', 'redox-RD-1042']);
  assert.equal(state.order.relay.deliveryId, 'cp_1');
  assert.equal(state.order.status, 'Pending', 'waiting for drop-off at the point stays Pending');

  Object.assign(state.relay.collection, { status: 'ready', ready_at: '2026-12-13T09:00:00.000Z', collect_by: '2026-12-16T09:00:00.000Z' });
  await syncRelayOrder(structuredClone(state.order));
  assert.equal(state.order.status, 'Shipped');
  assert.equal(state.order.relay.pickup.collectBy, '2026-12-16T09:00:00.000Z');

  state.relay.collection.status = 'collected';
  await syncRelayOrder(structuredClone(state.order));
  assert.equal(state.order.status, 'Delivered');

  const cancelled = await cancelRelayForOrder(structuredClone(state.order));
  assert.equal(cancelled.ok, false);
  assert.match(cancelled.message, /in Relay/);
  assert.equal(await handleRelayStatusUpdate({ id: 'cp_1', order_ref: 'RD-1042', status: 'delivered' }), 'ignored', 'rider updates never move a pickup order');
});

test('a pickup point that changed after payment waits for the shop, then books the new details', async () => {
  reset(pickupOrder());
  state.relay.points = [{ ...POINT, fee_pesewas: 1000, version: 'v2', address: '14 Oxford St' }];
  assert.equal((await dispatchRelayForOrder(1042)).ok, false);
  assert.equal(state.order.relay.newPrice, 10);
  assert.equal((await dispatchRelayForOrder(1042, { acceptPrice: 10 })).ok, true);
  assert.equal(state.order.relay.pickup.address, '14 Oxford St');
  assert.equal(state.order.relay.quotedPrice, 7.5);

  reset(pickupOrder());
  state.relay.points = [];
  const closed = await dispatchRelayForOrder(1042);
  assert.equal(closed.ok, false);
  assert.equal(state.order.relay.newPrice, null, 'a closed point has no price to agree to');
});

test('checkout prices a landmark to its spot and refuses one Relay does not list', async () => {
  reset();
  const landmark = { name: MALL.name, lat: MALL.lat, lng: MALL.lng };
  const quote = await quoteDeliveryForCheckout({ ...quoteInput, relayLandmark: landmark }, state.settings);
  assert.equal(quote.method, 'relay');
  assert.deepEqual(quote.relay.landmark, landmark);
  assert.deepEqual(state.calls.at(-1).body.dropoff, { area: 'East Legon', lat: MALL.lat, lng: MALL.lng });

  // A made-up spot next door to the station would otherwise buy a cheaper delivery.
  const fake = await quoteDeliveryForCheckout({ ...quoteInput, relayLandmark: { ...landmark, lat: 5.56 } }, state.settings);
  assert.equal(fake.method, 'none');
  assert.equal(fake.status, 400);
});

test('towns still work while Relay has no landmarks to offer', async () => {
  reset();
  state.relay.landmarks = null;
  assert.deepEqual((await getRelayLandmarks('East Legon')).landmarks, []);
  assert.equal((await quoteDeliveryForCheckout(quoteInput, state.settings)).fee, 34);

  reset();
  state.relay.down = true;
  await assert.rejects(getRelayLandmarks('East Legon'), 'an outage is not "none here"');
  assert.equal((await quoteDeliveryForCheckout(quoteInput, state.settings)).status, 503);
});

test('checkout charges the point’s own fee, and sends the customer back when the point changed', async () => {
  reset();
  const input = { shippingCity: 'Greater Accra', customerPhone: '0244102290', relayPoint: { id: 'pt_osu', version: 'v1' } };
  const quote = await quoteDeliveryForCheckout(input, state.settings);
  assert.equal(quote.method, 'relay-pickup');
  assert.equal(quote.fee, 7.5);
  assert.equal(quote.shippingAddress, 'Pickup point: Osu Station, 12 Oxford St');

  state.relay.points[0].version = 'v2';
  assert.equal((await quoteDeliveryForCheckout(input, state.settings)).code, 'pickup_changed');
  state.relay.points = [];
  assert.equal((await quoteDeliveryForCheckout(input, state.settings)).code, 'pickup_changed');

  reset();
  state.settings.relay.pickup = false;
  assert.equal((await quoteDeliveryForCheckout(input, state.settings)).code, 'pickup_changed');
  assert.equal((await quoteDeliveryForCheckout({ ...input, customerPhone: '+15551234567' }, normalizeDeliverySettings({}))).status, 400);
});

test('store pickup is free, uses the shop’s own address, and is refused once switched off', async () => {
  const store = { enabled: true, name: 'Redox store', address: '12 Oxford St, Osu', hours: 'Mon–Sat 10–6', readyTime: 'Ready within 24 hours', mapUrl: '' };
  const settings = normalizeDeliverySettings({ storePickup: store });
  // The browser's address and a made-up fee are ignored.
  const input = { shippingCity: 'Anywhere', shippingAddress: 'Fake place', customerPhone: '+15551234567', storePickup: true };
  const quote = await quoteDeliveryForCheckout(input, settings);
  assert.equal(quote.method, 'store-pickup');
  assert.equal(quote.fee, 0);
  assert.equal(quote.error, undefined);
  assert.equal(quote.shippingAddress, 'Store pickup: Redox store, 12 Oxford St, Osu');
  assert.equal(quote.shippingCity, 'Store pickup');

  const off = await quoteDeliveryForCheckout(input, normalizeDeliverySettings({ storePickup: { ...store, enabled: false } }));
  assert.equal(off.code, 'store_pickup_unavailable');
  assert.equal(off.status, 409);
  const noAddress = await quoteDeliveryForCheckout(input, normalizeDeliverySettings({ storePickup: { ...store, address: '' } }));
  assert.equal(noAddress.code, 'store_pickup_unavailable', 'no address means nowhere to send customers');
});

test('a status update that waited in Relay’s queue never takes the order backwards', async () => {
  reset();
  await dispatchRelayForOrder(1042);
  // Relay stamps a late update with the newest time but the status it was about.
  const events = ['received', 'assigned', 'picked_up', 'on_the_way', 'delivered'].map((status, i) => ({ status, at: `2026-12-12T1${i}:00:00.000Z` }));
  const update = { id: 'dl_1', order_ref: 'RD-1042', test: true, updated_at: '2026-12-12T14:00:00.000Z', events };
  await handleRelayStatusUpdate({ ...update, status: 'delivered' });
  await handleRelayStatusUpdate({ ...update, status: 'on_the_way' });
  assert.equal(state.order.relay.status, 'delivered');
  assert.equal(state.order.status, 'Delivered');
});
