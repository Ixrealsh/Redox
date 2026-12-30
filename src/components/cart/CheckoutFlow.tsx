'use client';

import Image from 'next/image';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/Button';
import { BagIcon, CheckIcon, ChevronLeftIcon, LightningIcon, LockIcon, MapPinIcon, StorefrontIcon } from '@/components/ui/Icons';
import { DeliveryPicker } from '@/components/cart/DeliveryPicker';
import { OfferBox } from '@/components/cart/OfferBox';
import { PickupPointPicker } from '@/components/cart/PickupPointPicker';
import { RelayPicker, type RelayPatch } from '@/components/cart/RelayPicker';
import { RelayBadge, RelayLogo } from '@/components/delivery/RelayLogo';
import { StorePickupCard } from '@/components/delivery/StorePickupCard';
import {
  CheckoutError,
  confirmPayment,
  forgetPendingCheckout,
  reportCheckoutClosed,
  runPaystackCheckout,
  startCheckout,
  type CheckoutCustomer,
  type CheckoutSession
} from '@/lib/checkout-client';
import {
  activeLocations,
  describeDelivery,
  GHANA_REGIONS,
  locationLabel,
  OUTSIDE_ACCRA_STATION_DELIVERY_FEE,
  quoteCheckoutDelivery,
  isStationRegion,
  ACCRA_DELIVERY_TIME,
  OUTSIDE_ACCRA_DELIVERY_TIME,
  RELAY_STANDARD_TIME,
  STORE_PICKUP_TIME,
  storePickupAvailable
} from '@/lib/delivery';
import { billWith } from '@/lib/discounts';
import { formatCurrency } from '@/lib/format';
import type { CustomerReceipt } from '@/lib/order-receipt';
import { formatGhanaPhone, isValidGhanaPhone } from '@/lib/phone';
import { normalizeGhanaPostAddress, relayDirections, type RelayAreaOption, type RelayLandmarkOption } from '@/lib/relay-shared';
import { useDeliverySettings } from '@/lib/use-delivery-settings';
import { useOffer } from '@/lib/use-offers';
import { useRelayCatalog } from '@/lib/use-relay-catalog';
import { effectiveUnitPrice } from '@/lib/wholesale';
import { getCartTotals, useCartStore, type CartItem } from '@/store/cart.store';
import styles from './CartDrawer.module.css';

const STEPS = ['Details', 'Delivery', 'Pay'] as const;
const SAVED_DETAILS_KEY = 'redox_checkout_details';
const OUTSIDE_ACCRA_REGIONS: readonly string[] = GHANA_REGIONS.filter((region) => region !== 'Greater Accra');

interface Details {
  fullName: string;
  phone: string;
  email: string;
}

interface DeliveryForm {
  /** A Relay rider in Accra, a Relay pickup point, the shop's own places and stations, or its own store. */
  mode: 'relay' | 'relay-pickup' | 'standard' | 'outside-accra' | 'store-pickup';
  locationId: string;
  /** The customer's town is not on the merchant's list. */
  unlisted: boolean;
  region: string;
  address: string;
  station: string;
  speed: 'standard' | 'urgent';
  /** Relay's name for the customer's Accra town. */
  relayArea: string;
  /** The landmark picked near that town. Never saved for next time: its price is only good for now. */
  relayLandmark: RelayLandmarkOption | null;
  /** Optional GhanaPost GPS address for the rider. */
  relayDigital: string;
  /** The pickup point chosen, and the version of its details the customer saw. Not saved either. */
  pointId: string;
  pointVersion: string;
}

type Errors = Partial<Record<keyof Details | 'location' | 'region' | 'address' | 'relayArea' | 'relayDigital' | 'point', string>>;

interface CheckoutFlowProps {
  items: CartItem[];
  /** Buy-now orders leave the customer's bag alone. */
  fromCart: boolean;
  /** Leaves checkout from the first step. */
  onExit: () => void;
  exitLabel: string;
  onSuccess: (receipt: CustomerReceipt) => void;
  onPending: (pending: { reference: string }) => void;
}

/** What the pickup tile says about money: never "free" when only some of the points are. */
function pickupPriceText(fees: number[]): string {
  const lowest = Math.min(...fees);
  const highest = Math.max(...fees);
  if (highest === 0) return 'free';
  if (lowest === 0) return 'some free';
  const price = formatCurrency(lowest).replace(/\.00$/, '');
  return lowest === highest ? price : `from ${price}`;
}

/** Returning customers should not have to type everything again. */
function readSaved(): { details: Details; delivery: DeliveryForm } {
  const blank = {
    details: { fullName: '', phone: '', email: '' },
    delivery: {
      mode: 'relay' as DeliveryForm['mode'],
      locationId: '',
      unlisted: false,
      region: '',
      address: '',
      station: '',
      speed: 'standard' as const,
      relayArea: '',
      relayLandmark: null,
      relayDigital: '',
      pointId: '',
      pointVersion: ''
    }
  };
  try {
    const saved = JSON.parse(localStorage.getItem(SAVED_DETAILS_KEY) || 'null');
    if (!saved || typeof saved !== 'object') return blank;
    const text = (value: unknown) => (typeof value === 'string' ? value.slice(0, 300) : '');
    return {
      details: { fullName: text(saved.fullName), phone: text(saved.phone), email: text(saved.email) },
      delivery: {
        ...blank.delivery,
        // An Accra rider comes first, unless this customer chose otherwise last time.
        mode: saved.mode === 'outside-accra' || saved.mode === 'relay-pickup' || saved.mode === 'store-pickup'
          ? saved.mode
          : saved.mode === 'standard' || (!saved.mode && (saved.locationId || saved.unlisted)) ? 'standard' : 'relay',
        relayArea: text(saved.relayArea).slice(0, 120),
        relayDigital: text(saved.relayDigital).slice(0, 20),
        locationId: text(saved.locationId),
        unlisted: saved.unlisted === true,
        region: (GHANA_REGIONS as readonly string[]).includes(saved.region) ? saved.region : '',
        address: text(saved.address),
        station: text(saved.station)
      }
    };
  } catch {
    return blank;
  }
}

function saveDetails(details: Details, delivery: DeliveryForm) {
  try {
    localStorage.setItem(SAVED_DETAILS_KEY, JSON.stringify({
      ...details,
      ...delivery,
      speed: undefined,
      relayLandmark: undefined,
      pointId: undefined,
      pointVersion: undefined
    }));
  } catch {
    /* Saving is a convenience only. */
  }
}

function isValidPhone(value: string) {
  const digits = value.replace(/\D/g, '');
  if (isValidGhanaPhone(formatGhanaPhone(value))) return true;
  // International numbers are fine too, written with their + prefix.
  return value.trim().startsWith('+') && digits.length >= 10 && digits.length <= 15;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function CheckoutFlow({ items, fromCart, onExit, exitLabel, onSuccess, onPending }: CheckoutFlowProps) {
  const [initial] = useState(readSaved);
  const [step, setStep] = useState(0);
  const [direction, setDirection] = useState<'forward' | 'back'>('forward');
  const [details, setDetails] = useState<Details>(initial.details);
  const [delivery, setDelivery] = useState<DeliveryForm>(initial.delivery);
  const [errors, setErrors] = useState<Errors>({});
  const [serverError, setServerError] = useState('');
  const [paying, setPaying] = useState(false);
  const [stage, setStage] = useState('');
  const scrollRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const firstRender = useRef(true);

  const { settings, loading: deliveryLoading } = useDeliverySettings();
  // Set when the shop switches Relay off while this checkout is open.
  const [relayWentOff, setRelayWentOff] = useState(false);
  const relayAllowed = !deliveryLoading && settings.relay.enabled && !relayWentOff;
  const relayCatalog = useRelayCatalog(settings.relay.enabled && !deliveryLoading);
  const relayEnabled = relayAllowed && !relayCatalog.unavailable && relayCatalog.doorstep;
  const points = relayCatalog.points;
  const pickupEnabled = !deliveryLoading && settings.relay.enabled && points.length > 0;
  // Set when the shop switches store pickup off while this checkout is open.
  const [storePickupWentOff, setStorePickupWentOff] = useState(false);
  const storePickupEnabled = !deliveryLoading && storePickupAvailable(settings) && !storePickupWentOff;
  const isStorePickup = storePickupEnabled && delivery.mode === 'store-pickup';
  const [remotePick, setRemotePick] = useState<RelayAreaOption | null>(null);
  // A choice the shop no longer offers falls through to the next one it does.
  // Store pickup that is no longer offered falls back the same way a rider would.
  const mode = delivery.mode === 'store-pickup' && !isStorePickup ? 'relay' : delivery.mode;
  const wantsRider = mode === 'relay' || (mode === 'relay-pickup' && !pickupEnabled);
  const isPickup = !isStorePickup && pickupEnabled && (mode === 'relay-pickup' || (mode === 'relay' && !relayEnabled && !settings.otherDeliveryEnabled));
  const isRelay = !isStorePickup && relayEnabled && (wantsRider || (!settings.otherDeliveryEnabled && mode === 'standard'));
  const isOtherDelivery = !isStorePickup && settings.otherDeliveryEnabled && (mode === 'standard' || (wantsRider && !relayEnabled));
  const isOutsideAccra = !isStorePickup && (mode === 'outside-accra' || (!settings.otherDeliveryEnabled && !relayEnabled && !isPickup));
  // Only the exact details the customer saw count as chosen: a point that changed must be picked again.
  const point = isPickup
    ? points.find((candidate) => candidate.id === delivery.pointId && candidate.version === delivery.pointVersion)
    : undefined;
  const relayOption = useMemo(() => {
    if (!delivery.relayArea) return null;
    return relayCatalog.areas.find((area) => area.area === delivery.relayArea)
      || (remotePick?.area === delivery.relayArea ? remotePick : null);
  }, [delivery.relayArea, relayCatalog.areas, remotePick]);
  const relayExpress = settings.relay.urgent && relayCatalog.urgentFee > 0;
  const relayUrgent = isRelay && relayExpress && delivery.speed === 'urgent';
  const landmark = relayOption ? delivery.relayLandmark : null;
  const listedRelayFee = relayOption
    ? Math.round(((landmark?.price ?? relayOption.price) + (relayUrgent ? relayCatalog.urgentFee : 0)) * 100) / 100
    : 0;
  // Relay's price moved while this page was open: the server said what it is now, for this exact choice.
  const relayChoice = JSON.stringify([delivery.relayArea, landmark?.name, landmark?.lat, landmark?.lng, relayUrgent]);
  const [newRelayFee, setNewRelayFee] = useState<{ choice: string; fee: number } | null>(null);
  const relayFee = newRelayFee?.choice === relayChoice ? newRelayFee.fee : listedRelayFee;
  const locations = useMemo(() => activeLocations(settings), [settings]);
  const hasLocations = locations.length > 0;
  const regionMode = !hasLocations || (delivery.unlisted && settings.allowUnlisted);
  const location = !regionMode ? locations.find((candidate) => candidate.id === delivery.locationId) : undefined;
  const placeRegion = regionMode ? delivery.region : location?.region || '';

  const quote = useMemo(
    () => quoteCheckoutDelivery(
      { locationId: regionMode ? undefined : location?.id, region: delivery.region, requested: delivery.speed },
      settings
    ),
    [regionMode, location?.id, delivery.region, delivery.speed, settings]
  );
  const placeChosen = isStorePickup
    ? true
    : isRelay
    ? Boolean(relayOption)
    : isPickup ? Boolean(point)
    : isOutsideAccra
      ? Boolean(delivery.region && delivery.station.trim().length >= 2)
      : isOtherDelivery ? (regionMode ? Boolean(delivery.region) : Boolean(location)) : false;
  const deliveryFee = isStorePickup
    ? 0
    : isRelay
    ? relayFee
    : isPickup ? point?.fee ?? 0
    : isOutsideAccra
      ? placeChosen ? OUTSIDE_ACCRA_STATION_DELIVERY_FEE : 0
      : isOtherDelivery && placeChosen && !quote.error ? quote.fee : 0;

  const { totalItems, subtotal, quantityByProductSlug } = getCartTotals(items);
  const code = useCartStore((state) => state.code);
  // The phone number counts once it is past its own step, so it is not asked at every key.
  const { ready: offerReady, correct: correctOffer, ...offered } = useOffer(items, { phone: step > 0 ? details.phone : '', fee: placeChosen && !deliveryLoading ? deliveryFee : null, active: true });
  const { serviceCharge, discount, total } = billWith(subtotal, deliveryFee, offered.offer);

  // A saved town the merchant has since removed must not stay selected.
  useEffect(() => {
    if (deliveryLoading || !delivery.locationId) return;
    if (!locations.some((candidate) => candidate.id === delivery.locationId)) {
      setDelivery((current) => ({ ...current, locationId: '' }));
    }
  }, [deliveryLoading, locations, delivery.locationId]);

  // Each step starts at the top, and screen readers hear its title.
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    scrollRef.current?.scrollTo({ top: 0 });
    headingRef.current?.focus({ preventScroll: true });
  }, [step]);

  const updateDetails = (key: keyof Details, value: string) => {
    setDetails((current) => ({ ...current, [key]: value }));
    if (errors[key]) setErrors((current) => ({ ...current, [key]: undefined }));
  };

  const updateDelivery = (patch: Partial<DeliveryForm>) => {
    setDelivery((current) => ({ ...current, ...patch }));
    setServerError('');
    setErrors((current) => ({
      ...current,
      location: undefined,
      region: undefined,
      relayArea: undefined,
      point: undefined,
      ...(patch.address !== undefined || patch.station !== undefined || patch.relayLandmark !== undefined ? { address: undefined } : {}),
      ...(patch.relayDigital !== undefined ? { relayDigital: undefined } : {})
    }));
  };

  const updateRelay = ({ relayOption: picked, ...rest }: RelayPatch) => {
    if (picked !== undefined) {
      setRemotePick(picked);
      updateDelivery({ ...rest, relayArea: picked?.area || '' });
    } else {
      updateDelivery(rest);
    }
  };

  const switchMode = (mode: DeliveryForm['mode']) => {
    if (mode === delivery.mode) return;
    updateDelivery({ mode, speed: 'standard' });
    setErrors((current) => ({ ...current, address: undefined, relayDigital: undefined }));
  };

  /** Relay calls and texts Ghana numbers; checked before the customer reaches payment. */
  const relayPhoneProblem = (isRelay || isPickup) && !isValidGhanaPhone(formatGhanaPhone(details.phone))
    ? isPickup
      ? 'Pickup needs a Ghana phone number for your pickup code. Tap Back and update your phone.'
      : 'Relay delivery needs a Ghana phone number for the rider. Tap Back and update your phone.'
    : '';

  const validateDetails = (): Errors => {
    const next: Errors = {};
    if (details.fullName.trim().length < 2) next.fullName = 'Enter your full name.';
    if (!isValidPhone(details.phone)) next.phone = 'Enter a valid phone number, e.g. 024 123 4567.';
    if (!EMAIL_PATTERN.test(details.email.trim())) next.email = 'Enter a valid email, e.g. you@gmail.com.';
    return next;
  };

  const validateDelivery = (): Errors => {
    const next: Errors = {};
    // Nothing to fill in: the store's address comes from the shop.
    if (isStorePickup) return next;
    if (isRelay) {
      if (!relayOption) {
        next.relayArea = 'Choose your area in Accra.';
      } else {
        if (relayDirections(landmark, delivery.address).length < 5) next.address = 'Tell the rider how to find you (at least 5 characters).';
        if (normalizeGhanaPostAddress(delivery.relayDigital) === null) next.relayDigital = 'Use the format GA-123-4567, or leave it empty.';
      }
      return next;
    }
    if (isPickup) {
      if (!point) next.point = 'Choose where you will collect your order.';
      return next;
    }
    if (isOutsideAccra) {
      if (!OUTSIDE_ACCRA_REGIONS.includes(delivery.region)) next.region = 'Choose a region outside Greater Accra.';
      if (delivery.station.trim().length < 2) next.address = 'Enter your town, for example Nkawkaw.';
      return next;
    }
    if (regionMode && !delivery.region) next.region = 'Choose your region.';
    if (!regionMode && !location) next.location = 'Choose your town or city.';
    // The address box appears once a place is chosen, so only ask for it then.
    // Station delivery to an unlisted town only needs the town, and a short name like "Aflao" is a whole town.
    const townOnly = regionMode && Boolean(delivery.region) && isStationRegion(delivery.region, settings);
    if ((regionMode ? delivery.region : location) && delivery.address.trim().length < (townOnly ? 2 : 5)) {
      next.address = townOnly ? 'Enter your town.' : 'Add a little more detail (at least 5 characters).';
    }
    return next;
  };

  const goTo = (target: number) => {
    setDirection(target > step ? 'forward' : 'back');
    setServerError('');
    setStep(target);
  };

  const next = () => {
    const found = step === 0 ? validateDetails() : validateDelivery();
    if (step === 1 && isOtherDelivery && quote.error && placeChosen) {
      setServerError(quote.error);
      return;
    }
    if (step === 1 && relayPhoneProblem && Object.keys(found).length === 0) {
      setServerError(relayPhoneProblem);
      return;
    }
    setErrors(found);
    if (Object.keys(found).length > 0) {
      // Take the customer straight to the first thing that needs fixing.
      const firstKey = Object.keys(found)[0];
      window.requestAnimationFrame(() => {
        scrollRef.current?.querySelector<HTMLElement>(`[data-field="${firstKey}"]`)?.focus();
      });
      return;
    }
    saveDetails(details, delivery);
    goTo(step + 1);
  };

  const back = () => {
    if (paying) return;
    if (step === 0) onExit();
    else goTo(step - 1);
  };

  const finishPayment = async (session: CheckoutSession, reference: string) => {
    setStage('Confirming your payment…');
    const result = await confirmPayment(reference, (attempt) => {
      if (attempt > 2) setStage(`Still confirming with Paystack… (${attempt})`);
    });
    setPaying(false);
    setStage('');

    if (result.paid && result.order) {
      forgetPendingCheckout();
      onSuccess(result.order);
      return;
    }
    if (result.outcome === 'failed' || result.outcome === 'abandoned') {
      forgetPendingCheckout();
      setServerError(result.message || 'That payment did not go through. Nothing was charged — you can try again.');
      return;
    }
    // Very likely paid, just unconfirmed here. The order is already recorded.
    onPending({ reference });
  };

  const pay = async () => {
    if (paying || deliveryLoading) return;
    const problems = { ...validateDetails(), ...validateDelivery() };
    if (Object.keys(problems).length > 0) {
      setErrors(problems);
      goTo(problems.fullName || problems.phone || problems.email ? 0 : 1);
      return;
    }
    if (isOtherDelivery && quote.error) {
      setServerError(quote.error);
      return;
    }
    if (relayPhoneProblem) {
      setServerError(relayPhoneProblem);
      return;
    }

    setPaying(true);
    setServerError('');
    setStage('Reserving your items…');
    saveDetails(details, delivery);

    const contact = {
      fullName: details.fullName.trim(),
      phone: details.phone.trim(),
      email: details.email.trim(),
      address: delivery.address.trim()
    };
    const customer: CheckoutCustomer = isStorePickup
      ? {
          ...contact,
          // The server writes the store's own name and address on the order.
          address: 'Store pickup',
          city: 'Store pickup',
          storePickup: true,
          expectedDeliveryFee: 0
        }
      : isRelay && relayOption
      ? {
          ...contact,
          address: relayDirections(landmark, delivery.address),
          city: `${relayOption.area}, Greater Accra`,
          deliveryMethod: relayUrgent ? 'urgent' : 'standard',
          relayArea: relayOption.area,
          relayLandmark: landmark ? { name: landmark.name, lat: landmark.lat, lng: landmark.lng } : undefined,
          relayDigital: normalizeGhanaPostAddress(delivery.relayDigital) || undefined,
          expectedDeliveryFee: relayFee
        }
      : isPickup && point
        ? {
            ...contact,
            // The server writes the point's own name and address on the order.
            address: `Pickup point: ${point.name}`,
            city: `${point.area}, Greater Accra`,
            relayPoint: { id: point.id, version: point.version },
            expectedDeliveryFee: point.fee
          }
      : isOutsideAccra
        ? {
            ...contact,
            address: delivery.station.trim(),
            city: delivery.region,
            outsideAccraStation: true,
            expectedDeliveryFee: OUTSIDE_ACCRA_STATION_DELIVERY_FEE
          }
      : isOtherDelivery
        ? {
          ...contact,
          city: location ? locationLabel(location) : delivery.region,
          deliveryMethod: delivery.speed,
          deliveryLocationId: location?.id,
          expectedDeliveryFee: quote.fee
        }
        : {
            ...contact,
            city: delivery.region,
            outsideAccraStation: true,
            expectedDeliveryFee: OUTSIDE_ACCRA_STATION_DELIVERY_FEE
          };

    let session: CheckoutSession;
    try {
      // The order is recorded here, before any money moves.
      session = await startCheckout(customer, items.map((item) => ({
        productId: item.productId,
        productSlug: item.productSlug,
        variantId: item.variantId,
        color: item.color,
        size: item.size,
        quantity: item.quantity
      })), { code, expected: discount });
    } catch (error) {
      setPaying(false);
      setStage('');
      if (error instanceof CheckoutError && error.code === 'relay_unavailable') {
        // Relay was switched off after this page loaded: nothing was charged,
        // so show the shop's other options and let the customer pick again.
        setRelayWentOff(true);
        setDelivery((current) => ({ ...current, mode: pickupEnabled ? 'relay-pickup' : 'standard', speed: 'standard' }));
        goTo(1);
        window.setTimeout(() => setServerError('Accra rider delivery just went off. Please choose a delivery option below.'), 0);
        return;
      }
      if (error instanceof CheckoutError && error.code === 'store_pickup_unavailable') {
        // The shop switched store pickup off after this page loaded: nothing was charged.
        setStorePickupWentOff(true);
        setDelivery((current) => ({ ...current, mode: 'relay', speed: 'standard' }));
        goTo(1);
        window.setTimeout(() => setServerError('Store pickup just became unavailable. Please choose a delivery option below.'), 0);
        return;
      }
      if (error instanceof CheckoutError && error.code === 'pickup_changed') {
        // The point closed or changed: get the current list and let them look again.
        const message = error.message;
        relayCatalog.reload();
        setDelivery((current) => ({ ...current, pointId: '', pointVersion: '' }));
        goTo(1);
        window.setTimeout(() => setServerError(message), 0);
        return;
      }
      if (error instanceof CheckoutError && error.code === 'discount_changed' && error.offered) correctOffer(error.offered);
      if (error instanceof CheckoutError && error.code === 'delivery_price_changed') {
        if (isRelay && error.deliveryFee !== undefined) {
          setNewRelayFee({ choice: relayChoice, fee: error.deliveryFee });
        } else {
          setServerError('The delivery price just changed. Refresh the page to see the new total before paying.');
          return;
        }
      }
      setServerError(error instanceof Error ? error.message : 'We could not start your checkout. Please try again.');
      return;
    }

    setStage('Opening secure payment…');
    await runPaystackCheckout(session, customer, {
      onPaid: (reference) => {
        void finishPayment(session, reference);
      },
      onCancelled: (reference) => {
        reportCheckoutClosed(reference);
        forgetPendingCheckout();
        setPaying(false);
        setStage('');
        setServerError('Payment was cancelled. Nothing was charged — tap Pay to try again.');
      },
      onError: (message) => {
        forgetPendingCheckout();
        setPaying(false);
        setStage('');
        setServerError(message);
      },
      onRedirect: () => setStage('Taking you to Paystack…')
    }, { fromCart });
  };

  const deliveryWords = describeDelivery(
    placeChosen ? (isStorePickup ? 'store-pickup' : isRelay ? 'relay' : isPickup ? 'relay-pickup' : isOutsideAccra ? 'station' : quote.method) : undefined,
    deliveryFee,
    { urgent: relayUrgent }
  );
  const deliveryPriceText = !placeChosen
    ? (isRelay ? 'Choose area' : isPickup ? 'Choose a point' : isOutsideAccra ? 'Choose region and town' : 'Choose location')
    : deliveryFee > 0 ? formatCurrency(deliveryFee) : 'Free';

  const field = (
    key: keyof Details,
    label: string,
    input: { type: string; placeholder: string; autoComplete: string; inputMode?: 'tel' | 'email' | 'text' },
    hint?: ReactNode
  ) => (
    <div className={styles.field}>
      <label className={styles.fieldLabel} htmlFor={`checkout-${key}`}>{label}</label>
      <input
        aria-describedby={errors[key] ? `checkout-${key}-error` : hint ? `checkout-${key}-hint` : undefined}
        aria-invalid={Boolean(errors[key])}
        autoComplete={input.autoComplete}
        className={styles.input}
        data-field={key}
        id={`checkout-${key}`}
        inputMode={input.inputMode}
        onChange={(event) => updateDetails(key, event.target.value)}
        placeholder={input.placeholder}
        type={input.type}
        value={details[key]}
      />
      {errors[key] ? (
        <p className={styles.fieldError} id={`checkout-${key}-error`}>{errors[key]}</p>
      ) : hint ? (
        <p className={styles.fieldHint} id={`checkout-${key}-hint`}>{hint}</p>
      ) : null}
    </div>
  );

  return (
    <>
      <div className={styles.scroll} ref={scrollRef}>
        <ol aria-label="Checkout progress" className={styles.progress}>
          {STEPS.map((label, index) => (
            <li
              aria-current={index === step ? 'step' : undefined}
              className={`${styles.progressStep} ${index < step ? styles.progressDone : ''} ${index === step ? styles.progressActive : ''}`}
              key={label}
            >
              <button
                className={styles.progressButton}
                disabled={index >= step || paying}
                onClick={() => goTo(index)}
                type="button"
              >
                <span className={styles.progressDot}>{index < step ? <CheckIcon height={14} width={14} /> : index + 1}</span>
                {label}
              </button>
            </li>
          ))}
        </ol>

        <div className={`${styles.stepPanel} ${direction === 'back' ? styles.stepBack : ''}`} key={step}>
          {step === 0 && (
            <section aria-labelledby="checkout-step-title">
              <h3 className={styles.stepTitle} id="checkout-step-title" ref={headingRef} tabIndex={-1}>Your details</h3>
              <p className={styles.stepLead}>We&apos;ll text your order updates to this number.</p>
              {field('fullName', 'Full name', { type: 'text', placeholder: 'e.g. Ama Mensah', autoComplete: 'name' })}
              {field('phone', 'Phone number', { type: 'tel', placeholder: 'e.g. 024 123 4567', autoComplete: 'tel', inputMode: 'tel' })}
              {field('email', 'Email', { type: 'email', placeholder: 'you@gmail.com', autoComplete: 'email', inputMode: 'email' }, 'Your payment receipt is sent here.')}
            </section>
          )}

          {step === 1 && (
            <section aria-labelledby="checkout-step-title">
              <h3 className={styles.stepTitle} id="checkout-step-title" ref={headingRef} tabIndex={-1}>
                {storePickupEnabled ? 'Delivery or pickup?' : 'Where should we deliver?'}
              </h3>

              <div aria-label="Delivery type" className={styles.modeTiles} role="radiogroup">
                {relayEnabled && (
                  <button
                    aria-checked={isRelay}
                    className={`${styles.modeTile} ${isRelay ? styles.modeTileOn : ''}`}
                    onClick={() => switchMode('relay')}
                    role="radio"
                    type="button"
                  >
                    <span className={styles.modeTop}>
                      <RelayBadge size={36} />
                      <span className={styles.modeBadge}><LightningIcon size={11} /> Fastest</span>
                    </span>
                    <strong>Relay</strong>
                    <small>Accra only · {RELAY_STANDARD_TIME}{relayCatalog.fromPrice ? ` · from ${formatCurrency(relayCatalog.fromPrice).replace(/\.00$/, '')}` : ''}</small>
                  </button>
                )}
                {pickupEnabled && (
                  <button
                    aria-checked={isPickup}
                    className={`${styles.modeTile} ${isPickup ? styles.modeTileOn : ''}`}
                    onClick={() => switchMode('relay-pickup')}
                    role="radio"
                    type="button"
                  >
                    <span className={styles.modeTop}>
                      <span aria-hidden="true" className={styles.modeIcon}><BagIcon size={18} /></span>
                    </span>
                    <strong>{storePickupEnabled ? 'Pickup point' : 'Pick up'}</strong>
                    <small>
                      {points.length} {points.length === 1 ? 'point' : 'points'} · {pickupPriceText(points.map((item) => item.fee))}
                    </small>
                  </button>
                )}
                {storePickupEnabled && (
                  <button
                    aria-checked={isStorePickup}
                    className={`${styles.modeTile} ${isStorePickup ? styles.modeTileOn : ''}`}
                    onClick={() => switchMode('store-pickup')}
                    role="radio"
                    type="button"
                  >
                    <span className={styles.modeTop}>
                      <span aria-hidden="true" className={styles.modeIcon}><StorefrontIcon size={18} /></span>
                      <span className={styles.modeBadge}>Free</span>
                    </span>
                    <strong>Store pickup</strong>
                    <small>Collect it yourself · {STORE_PICKUP_TIME}</small>
                  </button>
                )}
                {settings.otherDeliveryEnabled && (
                  <button
                    aria-checked={isOtherDelivery}
                    className={`${styles.modeTile} ${isOtherDelivery ? styles.modeTileOn : ''}`}
                    onClick={() => switchMode('standard')}
                    role="radio"
                    type="button"
                  >
                    <span className={styles.modeTop}>
                      <span aria-hidden="true" className={styles.modeIcon}><MapPinIcon size={18} /></span>
                    </span>
                    <strong>Accra delivery</strong>
                    <small>Our listed places in Accra · {ACCRA_DELIVERY_TIME}</small>
                  </button>
                )}
                <button
                  aria-checked={isOutsideAccra}
                  className={`${styles.modeTile} ${isOutsideAccra ? styles.modeTileOn : ''}`}
                  onClick={() => switchMode('outside-accra')}
                  role="radio"
                  type="button"
                >
                  <span className={styles.modeTop}>
                    <span aria-hidden="true" className={styles.modeIcon}><MapPinIcon size={18} /></span>
                  </span>
                  <strong>Outside Accra</strong>
                  <small>Station delivery · GH₵10 · {OUTSIDE_ACCRA_DELIVERY_TIME}</small>
                </button>
              </div>

              {isStorePickup ? (
                <div className={styles.picker}>
                  <StorePickupCard
                    note={settings.storePickup.readyTime || undefined}
                    status="Free"
                    store={settings.storePickup}
                  />
                  <p className={styles.storePickupSteps}>
                    Pay now and we&apos;ll get your order ready. We&apos;ll text <strong>{details.phone || 'you'}</strong> when
                    it&apos;s ready, then come in whenever it suits you during opening hours and show your order number.
                  </p>
                </div>
              ) : isRelay ? (
                <RelayPicker
                  address={delivery.address}
                  catalog={relayCatalog}
                  digital={delivery.relayDigital}
                  errors={errors}
                  landmark={landmark}
                  onChange={updateRelay}
                  onUseOther={() => switchMode(settings.otherDeliveryEnabled ? 'standard' : 'outside-accra')}
                  onUseOutsideAccra={() => switchMode('outside-accra')}
                  option={relayOption}
                  speed={delivery.speed}
                  urgentAllowed={settings.relay.urgent}
                />
              ) : isPickup ? (
                <PickupPointPicker
                  error={errors.point}
                  onPick={(picked) => updateDelivery({ pointId: picked.id, pointVersion: picked.version })}
                  points={points}
                  selectedId={point?.id}
                />
              ) : isOutsideAccra ? (
                <div className={styles.picker}>
                  <p className={styles.infoNote}>
                    Choose your region and your town. Station delivery is GH₵10 only; our team will call to confirm the station in your town.
                  </p>
                  <div className={styles.field}>
                    <label className={styles.fieldLabel} htmlFor="checkout-outside-region">Your region</label>
                    <select
                      aria-invalid={Boolean(errors.region)}
                      className={styles.input}
                      data-field="region"
                      id="checkout-outside-region"
                      onChange={(event) => updateDelivery({ region: event.target.value })}
                      value={delivery.region === 'Greater Accra' ? '' : delivery.region}
                    >
                      <option disabled value="">Select your region</option>
                      {OUTSIDE_ACCRA_REGIONS.map((region) => <option key={region} value={region}>{region} Region</option>)}
                    </select>
                    {errors.region && <p className={styles.fieldError}>{errors.region}</p>}
                  </div>
                  <div className={styles.field}>
                    <label className={styles.fieldLabel} htmlFor="checkout-outside-station">Town</label>
                    <input
                      aria-describedby={errors.address ? 'checkout-outside-station-error' : 'checkout-outside-station-hint'}
                      aria-invalid={Boolean(errors.address)}
                      autoComplete="address-level2"
                      className={styles.input}
                      data-field="address"
                      id="checkout-outside-station"
                      onChange={(event) => updateDelivery({ station: event.target.value })}
                      placeholder="e.g. Nkawkaw"
                      type="text"
                      value={delivery.station}
                    />
                    {errors.address ? (
                      <p className={styles.fieldError} id="checkout-outside-station-error">{errors.address}</p>
                    ) : (
                      <p className={styles.fieldHint} id="checkout-outside-station-hint">Our team will call you to confirm where to collect it.</p>
                    )}
                  </div>
                </div>
              ) : isOtherDelivery ? (
              <DeliveryPicker
                address={delivery.address}
                errors={errors}
                loading={deliveryLoading}
                location={location}
                onChange={updateDelivery}
                placeRegion={placeRegion}
                quote={placeChosen ? quote : undefined}
                region={delivery.region}
                regionMode={regionMode}
                selectedId={delivery.locationId}
                settings={settings}
                speed={delivery.speed}
              />
              ) : null}
            </section>
          )}

          {step === 2 && (
            <section aria-labelledby="checkout-step-title">
              <h3 className={styles.stepTitle} id="checkout-step-title" ref={headingRef} tabIndex={-1}>Review &amp; pay</h3>

              <div className={styles.reviewCard}>
                <div className={styles.reviewHead}>
                  <span>{totalItems} {totalItems === 1 ? 'piece' : 'pieces'}</span>
                </div>
                <ul className={styles.reviewItems}>
                  {items.map((item) => {
                    const unit = effectiveUnitPrice(item, quantityByProductSlug.get(item.productSlug) || 0);
                    return (
                      <li key={item.variantId}>
                        <span className={styles.reviewThumb}>
                          <Image alt="" fill sizes="48px" src={item.image} />
                        </span>
                        <span className={styles.reviewItemText}>
                          <strong>{item.name}</strong>
                          <small>{item.color} · Size {item.size} · ×{item.quantity}</small>
                        </span>
                        <span className={styles.reviewItemPrice}>{formatCurrency(unit * item.quantity)}</span>
                      </li>
                    );
                  })}
                </ul>
              </div>

              <div className={styles.reviewCard}>
                <div className={styles.reviewHead}>
                  <span>Contact</span>
                  <button className={styles.editButton} disabled={paying} onClick={() => goTo(0)} type="button">Edit</button>
                </div>
                <p className={styles.reviewText}>
                  {details.fullName}<br />
                  {details.phone} · {details.email}
                </p>
              </div>

              <div className={styles.reviewCard}>
                <div className={styles.reviewHead}>
                  <span>{isStorePickup ? 'Pickup' : 'Delivery'}</span>
                  {(isRelay || isPickup) && <RelayLogo className={styles.reviewRelay} size={12} />}
                  <button className={styles.editButton} disabled={paying} onClick={() => goTo(1)} type="button">Edit</button>
                </div>
                <p className={styles.reviewText}>
                  {isStorePickup ? settings.storePickup.name
                    : isRelay ? `${relayOption?.area || delivery.relayArea}, Greater Accra`
                    : isPickup ? point?.name
                      : !isOutsideAccra && location ? locationLabel(location) : delivery.region}<br />
                  {isStorePickup ? [settings.storePickup.address, settings.storePickup.hours].filter(Boolean).join(' · ')
                    : isRelay ? relayDirections(landmark, delivery.address)
                    : isPickup ? [point?.address, point?.hours].filter(Boolean).join(' · ')
                      : isOutsideAccra ? delivery.station : delivery.address}
                  {isRelay && normalizeGhanaPostAddress(delivery.relayDigital) ? <> · {normalizeGhanaPostAddress(delivery.relayDigital)}</> : null}
                </p>
                <p className={styles.reviewMuted}>
                  {deliveryWords.label} · {deliveryPriceText}
                  {isRelay || isPickup || isStorePickup
                    ? ` · ${deliveryWords.detail}`
                    : isOutsideAccra
                      ? ` · ${deliveryWords.detail}`
                      : quote.method === 'location' && location?.note ? ` · ${location.note}` : quote.method !== 'location' ? ` · ${deliveryWords.detail}` : ''}
                </p>
              </div>
              <div className={styles.offers}><OfferBox {...offered} nudge={null} /></div>
            </section>
          )}
        </div>
      </div>

      <div className={styles.checkoutFooter}>
        {serverError && (
          <div className={styles.alert} role="alert">{serverError}</div>
        )}

        {/* The full breakdown on the last step; a single total before that keeps phones uncluttered. */}
        {step === 2 ? (
          <dl className={styles.totals}>
            <div><dt>Subtotal</dt><dd>{formatCurrency(subtotal)}</dd></div>
            {offered.offer && offered.offer.goods > 0 && <div className={styles.offRow}><dt>{offered.offer.name}</dt><dd>−{formatCurrency(discount)}</dd></div>}
            <div><dt>Service fee (2%)</dt><dd>{formatCurrency(serviceCharge)}</dd></div>
            <div><dt>{isStorePickup ? 'Store pickup' : 'Delivery'}</dt><dd>{deliveryPriceText}</dd></div>
            {offered.offer && offered.offer.delivery > 0 && <div className={styles.offRow}><dt>{offered.offer.name}</dt><dd>−{formatCurrency(discount)}</dd></div>}
            <div className={styles.totalRow}><dt>Total</dt><dd>{formatCurrency(total)}</dd></div>
          </dl>
        ) : (
          <div className={styles.compactTotal}>
            <span>Total{step === 1 && placeChosen && !isStorePickup ? ' incl. delivery' : ''}{discount > 0 && `, ${formatCurrency(discount)} off`}</span>
            <strong>{formatCurrency(total)}</strong>
          </div>
        )}

        {step < 2 ? (
          <Button disabled={step === 1 && deliveryLoading} fullWidth onClick={next} size="lg">
            Continue
          </Button>
        ) : (
          <Button disabled={deliveryLoading || !offerReady} fullWidth loading={paying} onClick={pay} size="lg">
            {paying ? stage || 'Connecting…' : <><LockIcon height={18} width={18} /> Pay {formatCurrency(total)}</>}
          </Button>
        )}

        <div className={styles.footerRow}>
          <button className={styles.backButton} disabled={paying} onClick={back} type="button">
            <ChevronLeftIcon height={16} width={16} /> {step === 0 ? exitLabel : 'Back'}
          </button>
          <span className={styles.secureNote}>Secured by Paystack · MoMo, card or bank</span>
        </div>
      </div>
    </>
  );
}
