import assert from 'node:assert/strict';
import test from 'node:test';
import { signRelayPayload, verifyRelaySignature } from '../src/lib/relay-signature.ts';
import {
  buildRelayDeliveryBody,
  canCancelRelay,
  canRebookRelay,
  formatRelayEta,
  normalizeGhanaPostAddress,
  parseRelayInfo,
  relayEmbedUrl,
  relayIdempotencyKey,
  relayItemSummary,
  relayProgressIndex,
  relayStatusToOrderStatus,
  toRelaySnapshot
} from '../src/lib/relay-shared.ts';
import { describeDelivery, normalizeDeliveryMethod, normalizeDeliverySettings, relayAutoBookingOn } from '../src/lib/delivery.ts';
import { autoDeliveryDueAt } from '../src/lib/auto-delivery.ts';
import { buildShippedSms } from '../src/lib/shipping-sms.ts';

const SECRET = 'whsec_test_4fQ9cY2kLm8RtA';

test('Relay status updates are accepted only with a fresh, matching signature', () => {
  const body = JSON.stringify({ id: 'whd_1', event: 'delivery.on_the_way', delivery: { id: 'dl_1' } });
  const now = 1_795_708_800;
  const header = signRelayPayload(body, SECRET, now);

  assert.equal(verifyRelaySignature(body, header, SECRET, now), true);
  assert.equal(verifyRelaySignature(body, header, SECRET, now + 299), true, 'inside five minutes');
  assert.equal(verifyRelaySignature(body, header, SECRET, now + 301), false, 'replayed later');
  assert.equal(verifyRelaySignature(`${body} `, header, SECRET, now), false, 'body changed');
  assert.equal(verifyRelaySignature(body, header, 'whsec_other', now), false, 'wrong secret');
  assert.equal(verifyRelaySignature(body, '', SECRET, now), false);
  assert.equal(verifyRelaySignature(body, null, SECRET, now), false);
  assert.equal(verifyRelaySignature(body, `t=${now}`, SECRET, now), false, 'no v1');
  assert.equal(verifyRelaySignature(body, header, '', now), false, 'no secret configured');

  // A rotated secret can send two v1 values; either may match.
  const v1 = header.split('v1=')[1];
  assert.equal(verifyRelaySignature(body, `t=${now},v1=deadbeef,v1=${v1}`, SECRET, now), true);
});

test('the signature is computed exactly as the Relay guide documents', async () => {
  const { createHmac } = await import('node:crypto');
  const body = '{"a":1}';
  const t = 1_700_000_000;
  const expected = createHmac('sha256', SECRET).update(`${t}.${body}`).digest('hex');
  assert.equal(signRelayPayload(body, SECRET, t), `t=${t},v1=${expected}`);
});

test('Relay statuses only ever move a paid order forward', () => {
  assert.equal(relayStatusToOrderStatus('received', 'Pending'), 'Processing');
  assert.equal(relayStatusToOrderStatus('assigned', 'Pending'), 'Processing');
  assert.equal(relayStatusToOrderStatus('assigned', 'Processing'), null);
  assert.equal(relayStatusToOrderStatus('picked_up', 'Processing'), 'Shipped');
  assert.equal(relayStatusToOrderStatus('on_the_way', 'Pending'), 'Shipped');
  assert.equal(relayStatusToOrderStatus('delivered', 'Shipped'), 'Delivered');
  assert.equal(relayStatusToOrderStatus('received', 'Shipped'), null, 'never backwards');
  assert.equal(relayStatusToOrderStatus('delivered', 'Cancelled'), null, 'cancelled stays cancelled');
  assert.equal(relayStatusToOrderStatus('delivered', 'Awaiting Payment'), null, 'unpaid is untouched');
  assert.equal(relayStatusToOrderStatus('failed', 'Shipped'), null);
  assert.equal(relayStatusToOrderStatus('returned', 'Shipped'), null);
  assert.equal(relayStatusToOrderStatus('cancelled', 'Processing'), null);
  assert.equal(relayStatusToOrderStatus(undefined, 'Pending'), null);
});

test('cancel and rebook rules follow Relay: cancel before pickup only', () => {
  assert.ok(canCancelRelay('received'));
  assert.ok(canCancelRelay('assigned'));
  assert.ok(!canCancelRelay('picked_up'));
  assert.ok(!canCancelRelay('cancelled'));
  assert.ok(canRebookRelay('cancelled'));
  assert.ok(canRebookRelay('returned'));
  assert.ok(!canRebookRelay('failed'), 'Relay retries a failed attempt itself');
  assert.equal(relayProgressIndex('assigned'), 0);
  assert.equal(relayProgressIndex('on_the_way'), 2);
  assert.equal(relayProgressIndex('cancelled'), -1);
});

test('one order maps to one Relay delivery, with a new key only for a rebook', () => {
  assert.equal(relayIdempotencyKey(1042), 'redox-RD-1042');
  assert.equal(relayIdempotencyKey(1042, 1), 'redox-RD-1042');
  assert.equal(relayIdempotencyKey(1042, 2), 'redox-RD-1042-r2');
  assert.ok(relayIdempotencyKey(99999999, 9).length <= 255);
});

test('GhanaPost GPS addresses are tidied or refused', () => {
  assert.equal(normalizeGhanaPostAddress('ga-123-4567'), 'GA-123-4567');
  assert.equal(normalizeGhanaPostAddress(' GA 1234 5678 '), 'GA-1234-5678');
  assert.equal(normalizeGhanaPostAddress('GA1234567'), 'GA-123-4567');
  assert.equal(normalizeGhanaPostAddress(''), '');
  assert.equal(normalizeGhanaPostAddress(undefined), '');
  assert.equal(normalizeGhanaPostAddress('near the church'), null);
  assert.equal(normalizeGhanaPostAddress('G-12-3'), null);
});

const order = {
  id: 1042,
  customerName: 'Ama Owusu',
  customerPhone: '024 410 2290',
  shippingAddress: 'Behind the Methodist church, black gate',
  totalQuantity: 3,
  items: [
    { productName: 'Heavy Tee', color: 'Black', size: 'L', quantity: 2 },
    { productName: 'Dad Cap', color: 'Red', size: 'One size', quantity: 1 }
  ],
  relay: { area: 'East Legon', urgent: true, quotedPrice: 48, digital: 'ga-123-4567' }
};

test('a paid web order becomes a Relay delivery with nothing to collect', () => {
  const body = buildRelayDeliveryBody(order);
  assert.deepEqual(body.customer, { name: 'Ama Owusu', phone: '024 410 2290' });
  assert.deepEqual(body.dropoff, { area: 'East Legon', landmark: 'Behind the Methodist church, black gate', digital: 'GA-123-4567' });
  assert.equal(body.collect, 0);
  assert.equal(body.fee_paid_by, 'shop');
  assert.equal(body.order_ref, 'RD-1042');
  assert.equal(body.urgent, true);
  assert.equal(body.item, '3 items · Heavy Tee Black/L x2, Dad Cap Red/One size');
  assert.ok(body.note.length <= 500);
  // Relay refuses unknown fields, so the body carries only documented ones.
  assert.deepEqual(Object.keys(body).sort(), ['collect', 'customer', 'dropoff', 'fee_paid_by', 'item', 'note', 'order_ref', 'urgent']);
});

test('the delivery body respects Relay field limits', () => {
  const long = buildRelayDeliveryBody({
    ...order,
    customerName: 'N'.repeat(300),
    shippingAddress: 'Turn left '.repeat(60),
    items: Array.from({ length: 40 }, (_, index) => ({ productName: `Product ${index}`, color: 'Black', size: 'XL', quantity: 1 })),
    relay: { area: 'Osu', urgent: false, quotedPrice: 34, digital: 'not a code' }
  });
  assert.ok(long.customer.name.length <= 120);
  assert.ok(long.dropoff.landmark.length <= 300);
  assert.ok(long.item.length <= 200 && long.item.length >= 2);
  assert.equal('digital' in long.dropoff, false, 'an invalid GhanaPost code is left out, not sent');
  assert.equal(relayItemSummary({ items: [], totalQuantity: 0 }), '1 item · REDOXDESIGNX order');
  assert.throws(() => buildRelayDeliveryBody({ ...order, relay: undefined }));
});

test("Relay's delivery record is reduced to what the order keeps, and read back safely", () => {
  const snapshot = toRelaySnapshot({
    id: 'dl_8Kq2mXa7Tn3PcR',
    ref: 'DL-1027',
    status: 'on_the_way',
    test: false,
    price: 34,
    rider: 'Kwame',
    eta: { from: '2026-11-26T15:10:00.000Z', to: '2026-11-26T15:30:00.000Z' },
    tracking_url: 'https://track.shabs.dev/k7Qm2xR9pLwd',
    failed_reason: null,
    received_by: null,
    updated_at: '2026-11-26T14:31:05.000Z'
  });
  assert.deepEqual(snapshot, {
    deliveryId: 'dl_8Kq2mXa7Tn3PcR',
    ref: 'DL-1027',
    status: 'on_the_way',
    trackingUrl: 'https://track.shabs.dev/k7Qm2xR9pLwd',
    price: 34,
    test: false,
    rider: 'Kwame',
    eta: { from: '2026-11-26T15:10:00.000Z', to: '2026-11-26T15:30:00.000Z' },
    failedReason: null,
    receivedBy: null,
    updatedAt: '2026-11-26T14:31:05.000Z'
  });

  // A partial webhook payload does not wipe what it did not mention.
  assert.deepEqual(toRelaySnapshot({ id: 'dl_1', status: 'assigned' }), { deliveryId: 'dl_1', status: 'assigned' });
  assert.equal(toRelaySnapshot({ id: 'dl_1', status: 'teleported' }).status, undefined);
  assert.equal(toRelaySnapshot({ id: 'dl_1', tracking_url: 'javascript:alert(1)' }).trackingUrl, undefined);
  assert.equal(toRelaySnapshot({ id: 'dl_1', rider: { name: 'Kwame Mensah' } }).rider, 'Kwame');

  const stored = parseRelayInfo(JSON.stringify({ area: 'East Legon', urgent: true, quotedPrice: 48, ...snapshot }));
  assert.equal(stored.area, 'East Legon');
  assert.equal(stored.status, 'on_the_way');
  assert.equal(stored.rider, 'Kwame');
  assert.equal(parseRelayInfo(null), undefined);
  assert.equal(parseRelayInfo('{bad json'), undefined);
  assert.equal(parseRelayInfo({ urgent: true }), undefined, 'no area, no Relay record');
});

test('the live map uses Relay embed pages only', () => {
  assert.equal(relayEmbedUrl('https://track.shabs.dev/k7Qm2xR9pLwd'), 'https://track.shabs.dev/embed/k7Qm2xR9pLwd');
  assert.equal(relayEmbedUrl('http://track.shabs.dev/k7Qm2xR9pLwd'), null);
  assert.equal(relayEmbedUrl('https://track.shabs.dev/a/b'), null);
  assert.equal(relayEmbedUrl(undefined), null);
  assert.equal(relayEmbedUrl('not a url'), null);
});

test('ETA windows read in Accra time', () => {
  assert.equal(formatRelayEta({ from: '2026-11-26T15:10:00.000Z', to: '2026-11-26T15:30:00.000Z' }), '3:10 – 3:30 pm');
  assert.equal(formatRelayEta(null), '');
  assert.equal(formatRelayEta({ from: 'soon', to: 'later' }), '');
});

test('delivery settings turn Relay on by default and keep the merchant choices', () => {
  assert.deepEqual(normalizeDeliverySettings({}).relay, { enabled: true, autoDispatch: true, urgent: true });
  assert.deepEqual(
    normalizeDeliverySettings({ relay: { enabled: false, autoDispatch: false, urgent: false } }).relay,
    { enabled: false, autoDispatch: false, urgent: false }
  );
  assert.equal(normalizeDeliveryMethod('relay'), 'relay');
  assert.equal(describeDelivery('relay', 34).label, 'Relay delivery');
  assert.match(describeDelivery('relay', 34).detail, /24–48 hours/);
  assert.equal(describeDelivery('relay', 48, { urgent: true }).label, 'Relay express');
});

test('a booked Relay rider stops the 24-hour auto-delivery clock', () => {
  const started = '2026-11-01T10:00:00.000Z';
  assert.ok(autoDeliveryDueAt({ status: 'Shipped', fulfilmentStartedAt: started }));
  assert.equal(autoDeliveryDueAt({ status: 'Shipped', fulfilmentStartedAt: started, relay: { deliveryId: 'dl_1' } }), null);
  assert.ok(autoDeliveryDueAt({ status: 'Shipped', fulfilmentStartedAt: started, relay: {} }), 'not booked yet: clock runs');
});

test('the shipped text for a Relay order carries the rider tracking link in one segment', () => {
  const message = buildShippedSms({ id: 1042, relay: { trackingUrl: 'https://track.shabs.dev/k7Qm2xR9pLwd' } });
  assert.match(message, /Order RD-1042 is on its way with a Relay Dispatch rider/);
  assert.match(message, /https:\/\/track\.shabs\.dev\/k7Qm2xR9pLwd$/);
  assert.match(message, /^[\x20-\x7E]+$/);
  assert.ok(message.length <= 160);
  assert.match(buildShippedSms({ id: 7, relay: {} }), /expect a call/);
});

test('switching Relay off stops new bookings, whatever the auto-booking switch says', () => {
  const on = normalizeDeliverySettings({ relay: { enabled: true, autoDispatch: true, urgent: true } });
  assert.equal(relayAutoBookingOn(on), true);
  assert.equal(relayAutoBookingOn({ relay: { ...on.relay, enabled: false } }), false, 'off means no new riders');
  assert.equal(relayAutoBookingOn({ relay: { ...on.relay, autoDispatch: false } }), false, 'manual booking only');
  // An older settings row without Relay keeps it on, ready for when a key is added.
  assert.equal(relayAutoBookingOn(normalizeDeliverySettings({ eligibleRegions: ['Ashanti'], urgentFee: 0 })), true);
});
