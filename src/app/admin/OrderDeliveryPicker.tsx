'use client';

import { useState } from 'react';
import { DeliveryPicker } from '@/components/cart/DeliveryPicker';
import { RelayPicker } from '@/components/cart/RelayPicker';
import { RelayLogo } from '@/components/delivery/RelayLogo';
import { activeLocations, GHANA_REGIONS, OUTSIDE_ACCRA_STATION_DELIVERY_FEE, quoteCheckoutDelivery, RELAY_STANDARD_TIME } from '@/lib/delivery';
import { formatCurrency } from '@/lib/format';
import { adminDeliverySchema } from '@/lib/order-schema';
import { relayDirections, type RelayAreaOption, type RelayLandmarkOption } from '@/lib/relay-shared';
import { useDeliverySettings } from '@/lib/use-delivery-settings';
import { useRelayCatalog } from '@/lib/use-relay-catalog';
import styles from '@/components/cart/CartDrawer.module.css';
import adminStyles from './OrderDeliveryPicker.module.css';

interface DeliveryForm {
  mode: '' | 'relay' | 'standard' | 'outside-accra' | 'pickup';
  locationId: string;
  unlisted: boolean;
  region: string;
  address: string;
  station: string;
  speed: 'standard' | 'urgent';
  relayOption: RelayAreaOption | null;
  relayLandmark: RelayLandmarkOption | null;
  relayDigital: string;
}

const emptyDelivery: DeliveryForm = {
  mode: '', locationId: '', unlisted: false, region: '', address: '', station: '',
  speed: 'standard', relayOption: null, relayLandmark: null, relayDigital: ''
};

/** Uses the storefront catalog, pickers and pricing; never an editable delivery charge. */
export function useOrderDelivery(customerName: string, customerPhone: string) {
  const [form, setForm] = useState<DeliveryForm>(emptyDelivery);
  const { settings, loading } = useDeliverySettings();
  const catalog = useRelayCatalog(!loading && settings.relay.enabled);
  const [relayWentOff, setRelayWentOff] = useState(false);
  const relayEnabled = settings.relay.enabled && !catalog.unavailable && catalog.doorstep && !relayWentOff;
  const landmark = form.relayOption ? form.relayLandmark : null;
  const [updatedFee, setUpdatedFee] = useState<{ signature: string; fee: number } | null>(null);
  const locations = activeLocations(settings);
  const regionMode = !locations.length || (form.unlisted && settings.allowUnlisted);
  const location = regionMode ? undefined : locations.find((place) => place.id === form.locationId);
  const urgent = form.speed === 'urgent' && (form.mode !== 'relay' || (settings.relay.urgent && catalog.urgentFee > 0));
  const quote = quoteCheckoutDelivery({ locationId: regionMode ? undefined : form.locationId, region: form.region, requested: urgent ? 'urgent' : 'standard' }, settings);
  const estimatedFee = form.mode === 'relay'
    ? form.relayOption ? Math.round(((landmark?.price ?? form.relayOption.price) + (urgent ? catalog.urgentFee : 0)) * 100) / 100 : 0
    : form.mode === 'outside-accra' ? OUTSIDE_ACCRA_STATION_DELIVERY_FEE
      : form.mode === 'standard' ? quote.fee : 0;
  const selection = {
    deliveryMode: form.mode,
    deliveryMethod: urgent ? 'urgent' as const : 'standard' as const,
    shippingAddress: (form.mode === 'outside-accra' ? form.station
      : form.mode === 'pickup' ? ''
        : form.mode === 'relay' ? relayDirections(landmark, form.address) : form.address).trim(),
    shippingCity: form.mode === 'relay' ? `${form.relayOption?.area || ''}, Greater Accra`
      : form.mode === 'pickup' ? '' : form.mode === 'standard' ? quote.shippingCity : form.region,
    ...(form.mode === 'relay' ? {
      relayArea: form.relayOption?.area,
      relayDigital: form.relayDigital.trim(),
      ...(landmark ? { relayLandmark: { name: landmark.name, lat: landmark.lat, lng: landmark.lng } } : {})
    } : {}),
    ...(form.mode === 'standard' && !regionMode ? { deliveryLocationId: location?.id } : {})
  };
  const signature = JSON.stringify(selection);
  const fee = updatedFee?.signature === signature ? updatedFee.fee : estimatedFee;
  const payload = { ...selection, expectedDeliveryFee: fee };
  const validation = adminDeliverySchema.safeParse({ ...payload, customerName, customerPhone });
  const problem = !form.mode ? 'Choose delivery or customer collection.'
    : form.mode !== 'pickup' && loading ? 'Loading delivery options…'
      : form.mode === 'relay' && !relayEnabled ? 'Relay is unavailable. Choose another delivery option.'
        : form.mode === 'relay' && catalog.loading ? 'Loading Relay areas…'
          : form.mode === 'relay' && catalog.error ? catalog.error
            : form.mode === 'standard' && !settings.otherDeliveryEnabled ? 'Other delivery is turned off. Choose another option.'
              : form.mode === 'standard' && !regionMode && !location ? 'Choose a delivery place.'
                : form.mode === 'standard' && quote.error ? quote.error
                  : !validation.success ? validation.error.issues[0].message : '';

  const update = (patch: Partial<DeliveryForm>) => setForm((current) => ({ ...current, ...patch }));
  const switchMode = (mode: DeliveryForm['mode']) => update({ mode, speed: 'standard' });
  return {
    form, settings, loading, catalog, relayEnabled, regionMode, location, quote,
    fee, payload, problem, update, switchMode,
    reset: () => { setForm(emptyDelivery); setUpdatedFee(null); },
    handleServerError: (data: { code?: string; deliveryFee?: number }) => {
      if (data.code === 'delivery_price_changed' && typeof data.deliveryFee === 'number' && Number.isFinite(data.deliveryFee)) {
        setUpdatedFee({ signature, fee: data.deliveryFee });
      }
      if (data.code === 'relay_unavailable') setRelayWentOff(true);
    }
  };
}

export function OrderDeliveryPicker({ delivery, paidNow }: { delivery: ReturnType<typeof useOrderDelivery>; paidNow: boolean }) {
  const { form, settings, loading, catalog, relayEnabled, regionMode, location, quote, update, switchMode } = delivery;
  const choices = [
    ...(relayEnabled && !loading ? [{ mode: 'relay' as const, label: 'Relay Dispatch', detail: `Rider across Accra, ${RELAY_STANDARD_TIME.toLowerCase()}` }] : []),
    ...(!loading && settings.otherDeliveryEnabled ? [{ mode: 'standard' as const, label: 'Other delivery', detail: 'Listed places and regional options' }] : []),
    { mode: 'outside-accra' as const, label: 'Outside Accra', detail: `Station delivery · ${formatCurrency(OUTSIDE_ACCRA_STATION_DELIVERY_FEE)}` },
    { mode: 'pickup' as const, label: 'Customer collection', detail: 'Collected in person · no delivery fee' }
  ];

  return (
    <div className={styles.picker}>
      <p className={styles.infoNote}>Choose how this customer will receive the order. For delivery, enter the recipient’s name, phone number and destination.</p>
      {loading && <p role="status">Loading delivery options…</p>}
      <div aria-label="Order delivery method" className={adminStyles.options} role="radiogroup">
        {choices.map((choice) => (
          <button aria-checked={form.mode === choice.mode} className={`${styles.modeTile} ${form.mode === choice.mode ? styles.modeTileOn : ''}`}
            key={choice.mode} onClick={() => switchMode(choice.mode)} role="radio" type="button">
            <strong>{choice.label}</strong><small>{choice.detail}</small>
          </button>
        ))}
      </div>
      {form.mode === 'relay' && relayEnabled && (
        <>
          <RelayPicker address={form.address} catalog={catalog} digital={form.relayDigital} errors={{}} landmark={form.relayLandmark}
            onChange={update} onUseOther={() => switchMode(settings.otherDeliveryEnabled ? 'standard' : 'outside-accra')}
            onUseOutsideAccra={() => switchMode('outside-accra')} option={form.relayOption} speed={form.speed} urgentAllowed={settings.relay.urgent} />
          <p className={styles.infoNote}>
            <RelayLogo size={14} />{' '}
            {!paidNow ? 'The rider can be booked after payment is confirmed.'
              : settings.relay.autoDispatch ? 'A rider will be booked automatically after this paid order is saved.'
                : 'Book the rider from the order’s Relay controls when the package is ready.'}
          </p>
        </>
      )}
      {form.mode === 'standard' && settings.otherDeliveryEnabled && (
        <DeliveryPicker address={form.address} errors={{}} loading={loading} location={location} onChange={update}
          placeRegion={regionMode ? form.region : location?.region || ''} quote={quote} region={form.region}
          regionMode={regionMode} selectedId={form.locationId} settings={settings} speed={form.speed} />
      )}
      {form.mode === 'outside-accra' && (
        <>
          <div className={styles.field}>
            <label className={styles.fieldLabel} htmlFor="admin-outside-region">Recipient’s region</label>
            <select className={styles.input} id="admin-outside-region" value={form.region === 'Greater Accra' ? '' : form.region} onChange={(event) => update({ region: event.target.value })}>
              <option value="" disabled>Select a region</option>
              {GHANA_REGIONS.filter((region) => region !== 'Greater Accra').map((region) => <option key={region} value={region}>{region} Region</option>)}
            </select>
          </div>
          <div className={styles.field}>
            <label className={styles.fieldLabel} htmlFor="admin-outside-station">Nearest bus station</label>
            <input className={styles.input} id="admin-outside-station" maxLength={500} placeholder="e.g. VIP Station, Kumasi" value={form.station} onChange={(event) => update({ station: event.target.value })} />
            <p className={styles.fieldHint}>Enter the station name and town. Our team will call the recipient to confirm.</p>
          </div>
        </>
      )}
      {form.mode === 'pickup' && <p className={styles.infoNote}>The customer collects the order in person. No rider will be booked.</p>}
    </div>
  );
}
