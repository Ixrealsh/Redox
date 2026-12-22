import {
  GHANA_REGIONS,
  OUTSIDE_ACCRA_STATION_DELIVERY_FEE,
  quoteCheckoutDelivery,
  storePickupAddress,
  storePickupAvailable,
  type CheckoutDeliveryQuote,
  type DeliverySettings
} from '@/lib/delivery';
import { formatGhanaPhone, isValidGhanaPhone } from '@/lib/phone';
import { forgetRelayCatalog, getRelayFulfilment, getRelayLandmarks, isRelayConfigured, quoteRelay, RelayError } from '@/lib/relay';
import { normalizeGhanaPostAddress, type RelayLandmark, type RelayOrderInfo } from '@/lib/relay-shared';

export interface CheckoutDeliveryInput {
  deliveryLocationId?: string;
  shippingCity: string;
  deliveryMethod?: 'standard' | 'urgent';
  /** Explicit GH₵10 station delivery for customers outside Greater Accra. */
  outsideAccraStation?: boolean;
  /** The customer collects from the shop's own store, free. */
  storePickup?: boolean;
  /** A Greater Accra town from Relay's list. Its presence means "deliver with Relay". */
  relayArea?: string;
  relayDigital?: string;
  /** The landmark picked near that town. Relay prices the delivery to its exact spot. */
  relayLandmark?: RelayLandmark;
  /** A Relay pickup point instead of a rider, with the version of its details the customer saw. */
  relayPoint?: { id: string; version: string };
  customerPhone: string;
}

export type ServerDeliveryQuote = CheckoutDeliveryQuote & {
  /** HTTP status for `error`: 400 for the customer to fix, 503 when Relay is unreachable. */
  status?: number;
  /**
   * `relay_unavailable`: riders are off; the browser moves the customer to other delivery.
   * `pickup_changed`: the chosen point closed or its details changed; the customer picks again.
   * `store_pickup_unavailable`: the shop switched store pickup off; the customer picks again.
   */
  code?: 'relay_unavailable' | 'pickup_changed' | 'store_pickup_unavailable';
  relay?: RelayOrderInfo;
  /** Where the order goes, when that is the shop's own data rather than the customer's words. */
  shippingAddress?: string;
};

/**
 * Whether the price the browser showed is still the real one. When it is not,
 * the saved price list is stale, so it is dropped for the next shopper.
 */
export function deliveryFeeChanged(delivery: ServerDeliveryQuote, expected: number | undefined): boolean {
  if (expected === undefined || Math.abs(expected - delivery.fee) <= 0.001) return false;
  if (delivery.method === 'relay') forgetRelayCatalog();
  return true;
}

/**
 * Prices delivery for an order on the server. Relay orders are quoted live by
 * Relay ("the quote is exactly what the delivery costs"); everything else uses
 * the merchant's own places and station rules, exactly as before.
 */
export async function quoteDeliveryForCheckout(
  input: CheckoutDeliveryInput,
  settings: DeliverySettings
): Promise<ServerDeliveryQuote> {
  if (input.storePickup) {
    // The store's own name and address go on the order, never the browser's text.
    if (!storePickupAvailable(settings)) {
      return {
        method: 'none',
        fee: 0,
        shippingCity: input.shippingCity,
        error: 'Store pickup is not available right now. Please choose a delivery option.',
        status: 409,
        code: 'store_pickup_unavailable'
      };
    }
    return {
      method: 'store-pickup',
      fee: 0,
      shippingCity: 'Store pickup',
      shippingAddress: storePickupAddress(settings.storePickup)
    };
  }

  if (input.outsideAccraStation) {
    const region = input.shippingCity.trim();
    if (!GHANA_REGIONS.includes(region as (typeof GHANA_REGIONS)[number]) || region === 'Greater Accra') {
      return {
        method: 'none',
        fee: 0,
        shippingCity: region || input.shippingCity,
        error: 'Choose a region outside Greater Accra for station delivery.'
      };
    }
    return {
      method: 'station',
      fee: OUTSIDE_ACCRA_STATION_DELIVERY_FEE,
      shippingCity: region
    };
  }

  if (!input.relayArea && !input.relayPoint && !settings.otherDeliveryEnabled) {
    return {
      method: 'none',
      fee: 0,
      shippingCity: input.shippingCity,
      error: 'Accra delivery is turned off. Choose Relay Dispatch or outside Accra station delivery.'
    };
  }

  if (!input.relayArea && !input.relayPoint) {
    return quoteCheckoutDelivery({
      locationId: input.deliveryLocationId,
      region: input.shippingCity,
      requested: input.deliveryMethod
    }, settings);
  }

  const fail = (error: string, status = 400, code?: ServerDeliveryQuote['code']): ServerDeliveryQuote => (
    { method: 'none', fee: 0, shippingCity: input.shippingCity, error, status, ...(code ? { code } : {}) }
  );

  if (input.relayPoint) return quotePickupPoint(input.relayPoint, input.customerPhone, settings, fail);

  if (!settings.relay.enabled || !isRelayConfigured() || !input.relayArea) {
    return fail('Accra rider delivery is off right now. Please choose another delivery option.', 409, 'relay_unavailable');
  }
  if (!isValidGhanaPhone(formatGhanaPhone(input.customerPhone))) {
    return fail('Relay delivery needs a Ghana phone number for the rider. Please update your phone number.');
  }
  const urgent = input.deliveryMethod === 'urgent';
  if (urgent && !settings.relay.urgent) {
    return fail('Express delivery is not available right now. Please choose standard.');
  }
  const digital = normalizeGhanaPostAddress(input.relayDigital);
  if (digital === null) return fail('Check your GhanaPost GPS address, e.g. GA-123-4567.');

  try {
    const landmark = input.relayLandmark;
    if (landmark) {
      // The spot sets the price, so it must be one Relay lists for this town.
      const { landmarks } = await getRelayLandmarks(input.relayArea);
      if (!landmarks.some((listed) => listed.name === landmark.name && listed.lat === landmark.lat && listed.lng === landmark.lng)) {
        return fail('That landmark is no longer listed. Choose another one, or describe the place yourself.');
      }
    }
    const quote = await quoteRelay({ area: input.relayArea, ...(landmark ? { lat: landmark.lat, lng: landmark.lng } : {}), urgent });
    return {
      method: 'relay',
      fee: quote.price,
      shippingCity: `${quote.area}, Greater Accra`,
      relay: {
        area: quote.area,
        ...(landmark ? { landmark } : {}),
        ...(digital ? { digital } : {}),
        urgent,
        quotedPrice: quote.price,
        ...(quote.zone ? { zone: quote.zone } : {}),
        ...(quote.minutes !== null ? { minutes: quote.minutes } : {})
      }
    };
  } catch (error) {
    if (error instanceof RelayError && error.code === 'express_disabled') {
      // The shop is set to pickup only in Relay.
      return fail('Accra rider delivery is off right now. Please choose another delivery option.', 409, 'relay_unavailable');
    }
    if (error instanceof RelayError && !error.retryable && error.code !== 'invalid_key' && error.code !== 'not_configured') {
      // unknown_area, outside_accra and the like: Relay's words are written for people.
      return fail(error.message);
    }
    console.error('[relay] Checkout quote failed:', error);
    return fail('Relay delivery is busy right now. Try again in a moment, or choose another delivery option.', 503);
  }
}

/**
 * Prices a pickup point from Relay's live list, never from the browser. A point
 * that has closed, or whose fee, address or hours changed since the customer
 * looked, goes back to them to choose again.
 */
async function quotePickupPoint(
  chosen: { id: string; version: string },
  customerPhone: string,
  settings: DeliverySettings,
  fail: (error: string, status?: number, code?: ServerDeliveryQuote['code']) => ServerDeliveryQuote
): Promise<ServerDeliveryQuote> {
  if (!settings.relay.enabled || !settings.relay.pickup || !isRelayConfigured()) {
    return fail('Pickup points are off right now. Please choose another delivery option.', 409, 'pickup_changed');
  }
  if (!isValidGhanaPhone(formatGhanaPhone(customerPhone))) {
    return fail('Pickup needs a Ghana phone number for your pickup code. Please update your phone number.');
  }

  try {
    const { points } = await getRelayFulfilment({ fresh: true });
    const point = points.find((candidate) => candidate.id === chosen.id);
    if (!point) return fail('That pickup point just closed. Please choose another one.', 409, 'pickup_changed');
    if (point.version !== chosen.version) {
      return fail('That pickup point’s details just changed. Please check them and choose again.', 409, 'pickup_changed');
    }
    return {
      method: 'relay-pickup',
      fee: point.fee,
      shippingCity: `${point.area}, Greater Accra`,
      shippingAddress: `Pickup point: ${point.name}, ${point.address}`,
      relay: { area: point.area, urgent: false, quotedPrice: point.fee, pickup: point }
    };
  } catch (error) {
    console.error('[relay] Pickup point check failed:', error);
    return fail('Pickup points are busy right now. Try again in a moment, or choose another delivery option.', 503);
  }
}
