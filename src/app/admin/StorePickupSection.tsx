'use client';

import { useState } from 'react';
import { StorePickupCard } from '@/components/delivery/StorePickupCard';
import {
  cleanMapUrl,
  MIN_STORE_ADDRESS_LENGTH,
  normalizeStorePickup,
  storePickupAvailable,
  type DeliverySettings,
  type StorePickupSettings
} from '@/lib/delivery';
import styles from './DeliverySettingsPanel.module.css';

interface StorePickupSectionProps {
  settings: DeliverySettings;
  busyId: string | null;
  persist: (next: DeliverySettings, message: string, busyKey: string) => Promise<boolean>;
}

/** Where customers collect their own orders: the shop's store, free of charge. */
export function StorePickupSection({ settings, busyId, persist }: StorePickupSectionProps) {
  const [form, setForm] = useState<StorePickupSettings>(settings.storePickup);
  const [error, setError] = useState('');
  const live = storePickupAvailable(settings);
  const changed = JSON.stringify(normalizeStorePickup(form)) !== JSON.stringify(settings.storePickup);

  const update = (patch: Partial<StorePickupSettings>) => {
    setForm((current) => ({ ...current, ...patch }));
    setError('');
  };

  const save = async () => {
    const clean = normalizeStorePickup(form);
    if (clean.enabled && clean.address.length < MIN_STORE_ADDRESS_LENGTH) {
      setError('Add the store’s address so customers know where to come.');
      return;
    }
    if (form.mapUrl.trim() && !cleanMapUrl(form.mapUrl)) {
      setError('The map link must start with https:// — copy it from Google Maps “Share”.');
      return;
    }
    const ok = await persist(
      { ...settings, storePickup: clean },
      clean.enabled ? 'Store pickup saved. Customers can choose it at checkout now.' : 'Store pickup saved and hidden from checkout.',
      'store-pickup'
    );
    if (ok) setForm(clean);
  };

  const toggle = async () => {
    const next = { ...settings.storePickup, enabled: !settings.storePickup.enabled };
    if (next.enabled && next.address.length < MIN_STORE_ADDRESS_LENGTH) {
      // Switching on with no address would show customers nowhere to go.
      update({ enabled: true });
      setError('Add the store’s address below, then press Save.');
      return;
    }
    const ok = await persist(
      { ...settings, storePickup: next },
      next.enabled ? 'Store pickup is now offered at checkout.' : 'Store pickup is now hidden from checkout.',
      'store-pickup-toggle'
    );
    if (ok) setForm((current) => ({ ...current, enabled: next.enabled }));
  };

  return (
    <section aria-labelledby="store-pickup-title" className={styles.panel}>
      <div className={styles.cardHead}>
        <div>
          <h3 id="store-pickup-title">Store pickup</h3>
          <p>
            Customers pay online, then collect the order themselves at your store. No delivery fee. They get a text
            when you mark the order <strong>Shipped</strong> (shown to them as “Ready to collect”), and you mark it
            <strong> Delivered</strong> when they pick it up.
          </p>
        </div>
      </div>

      <div className={styles.optionCard}>
        <div>
          <strong>Offer “Store pickup” at checkout</strong>
          <p>
            {live
              ? 'Customers can choose it now.'
              : settings.storePickup.enabled
                ? 'Turned on, but hidden until you add the store’s address below.'
                : 'Hidden from customers.'}
          </p>
        </div>
        <button
          aria-pressed={settings.storePickup.enabled}
          className={`${styles.switch} ${settings.storePickup.enabled ? styles.switchOn : ''}`}
          disabled={busyId === 'store-pickup-toggle'}
          onClick={() => void toggle()}
          type="button"
        >
          <span className={styles.switchKnob} />
          <span className={styles.switchLabel}>{settings.storePickup.enabled ? 'On' : 'Off'}</span>
        </button>
      </div>

      <label className={styles.label} htmlFor="store-pickup-name">Store name</label>
      <input
        className={styles.input}
        id="store-pickup-name"
        maxLength={80}
        onChange={(event) => update({ name: event.target.value })}
        placeholder="e.g. Redox store, Osu"
        type="text"
        value={form.name}
      />

      <label className={styles.label} htmlFor="store-pickup-address">Address customers come to</label>
      <input
        className={styles.input}
        id="store-pickup-address"
        maxLength={200}
        onChange={(event) => update({ address: event.target.value })}
        placeholder="e.g. 12 Oxford Street, opposite the mall, Osu, Accra"
        type="text"
        value={form.address}
      />

      <label className={styles.label} htmlFor="store-pickup-hours">Pickup hours</label>
      <input
        className={styles.input}
        id="store-pickup-hours"
        maxLength={120}
        onChange={(event) => update({ hours: event.target.value })}
        placeholder="e.g. Mon–Sat, 10am–6pm"
        type="text"
        value={form.hours}
      />

      <label className={styles.label} htmlFor="store-pickup-ready">When it’s usually ready</label>
      <input
        className={styles.input}
        id="store-pickup-ready"
        maxLength={80}
        onChange={(event) => update({ readyTime: event.target.value })}
        placeholder="e.g. Pick up anytime that suits you"
        type="text"
        value={form.readyTime}
      />

      <label className={styles.label} htmlFor="store-pickup-map">Map link (optional)</label>
      <input
        className={styles.input}
        id="store-pickup-map"
        inputMode="url"
        maxLength={300}
        onChange={(event) => update({ mapUrl: event.target.value })}
        placeholder="https://maps.app.goo.gl/…"
        type="url"
        value={form.mapUrl}
      />
      <p className={styles.helper}>In Google Maps, find your store, tap Share and copy the link. Customers get a “Get directions” button.</p>

      {error && <p className={styles.toastError} role="alert">{error}</p>}

      {form.address.trim() && (
        <div className={styles.previewBox}>
          <span className={styles.label}>What customers see</span>
          <StorePickupCard
            note={form.readyTime.trim() || undefined}
            status="Free"
            store={normalizeStorePickup({ ...form, mapUrl: cleanMapUrl(form.mapUrl) })}
          />
        </div>
      )}

      <button className={styles.primary} disabled={busyId === 'store-pickup' || !changed} onClick={() => void save()} type="button">
        {busyId === 'store-pickup' ? 'Saving…' : changed ? 'Save store pickup' : 'Saved'}
      </button>
    </section>
  );
}
