import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_DELIVERY_SETTINGS,
  describeDelivery,
  normalizeDeliveryMethod,
  normalizeDeliverySettings,
  storePickupAddress,
  storePickupAvailable
} from '../src/lib/delivery.ts';

test('before the admin saves anything, store pickup uses the shop’s public listing', () => {
  const settings = normalizeDeliverySettings({ eligibleRegions: ['Ashanti'], urgentFee: 0 });
  assert.equal(settings.storePickup.enabled, true);
  assert.equal(settings.storePickup.name, 'RedoxDesignX store');
  assert.equal(settings.storePickup.address, 'Christal Heights Street, Amasaman, Accra');
  assert.equal(settings.storePickup.mapUrl, 'https://www.google.com/maps/search/?api=1&query=redoxdesignx');
  assert.equal(storePickupAvailable(settings), true);
  assert.equal(storePickupAvailable(DEFAULT_DELIVERY_SETTINGS), true);
  // An empty saved row (the database default) also means nothing saved yet.
  assert.equal(normalizeDeliverySettings({ storePickup: {} }).storePickup.address, 'Christal Heights Street, Amasaman, Accra');
  // Switching it off is kept even before any details are saved.
  assert.equal(storePickupAvailable(normalizeDeliverySettings({ storePickup: { enabled: false } })), false);
});

test('whatever the admin saves replaces the listing, and round-trips unchanged', () => {
  const saved = normalizeDeliverySettings({ storePickup: { enabled: true, name: 'New shop', address: '5 Ring Road, Accra', hours: 'Daily', readyTime: '', mapUrl: '' } }).storePickup;
  assert.deepEqual(saved, { enabled: true, name: 'New shop', address: '5 Ring Road, Accra', hours: 'Daily', readyTime: '', mapUrl: '' });
  assert.deepEqual(normalizeDeliverySettings({ storePickup: saved }).storePickup, saved);
  const cleared = normalizeDeliverySettings({ storePickup: { ...saved, address: '' } });
  assert.equal(storePickupAvailable(cleared), false, 'clearing the address hides it');
});

test('store pickup shows once it has an address, and hides when switched off', () => {
  const store = { enabled: true, name: '  Redox   store ', address: '12 Oxford St, Osu', hours: 'Mon–Sat', readyTime: 'Same day', mapUrl: '' };
  const on = normalizeDeliverySettings({ storePickup: store });
  assert.equal(on.storePickup.name, 'Redox store');
  assert.equal(storePickupAvailable(on), true);
  assert.equal(storePickupAvailable(normalizeDeliverySettings({ storePickup: { ...store, enabled: false } })), false);
  assert.equal(storePickupAvailable(normalizeDeliverySettings({ storePickup: { ...store, address: 'Osu' } })), false, 'too short to find');
  assert.equal(normalizeDeliverySettings({ storePickup: { ...store, name: '' } }).storePickup.name, 'Our store');
  assert.equal(storePickupAddress(on.storePickup), 'Store pickup: Redox store, 12 Oxford St, Osu');
});

test('only a plain https map link is kept', () => {
  const link = (mapUrl) => normalizeDeliverySettings({ storePickup: { address: '12 Oxford St', mapUrl } }).storePickup.mapUrl;
  assert.equal(link('https://maps.app.goo.gl/abc123'), 'https://maps.app.goo.gl/abc123');
  assert.equal(link('javascript:alert(1)'), '');
  assert.equal(link('http://maps.example.com'), '');
  assert.equal(link('https://evil.example.com/"><script>'), '');
  assert.equal(link(''), '');
});

test('store pickup is a delivery method of its own, described to customers as free', () => {
  assert.equal(normalizeDeliveryMethod('store-pickup'), 'store-pickup');
  assert.equal(normalizeDeliveryMethod('store'), 'none');
  const words = describeDelivery('store-pickup', 0);
  assert.equal(words.label, 'Pick up at our store');
  assert.match(words.detail, /Free/);
});
