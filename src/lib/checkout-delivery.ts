import {
  GHANA_REGIONS,
  OUTSIDE_ACCRA_STATION_DELIVERY_FEE,
  quoteCheckoutDelivery,
  type CheckoutDeliveryQuote,
  type DeliverySettings
} from '@/lib/delivery';
import { formatGhanaPhone, isValidGhanaPhone } from '@/lib/phone';
import { isRelayConfigured, quoteRelay, RelayError } from '@/lib/relay';
import { normalizeGhanaPostAddress, type RelayOrderInfo } from '@/lib/relay-shared';

export interface CheckoutDeliveryInput {
  deliveryLocationId?: string;
  shippingCity: string;
  deliveryMethod?: 'standard' | 'urgent';
  /** Explicit GH₵10 station delivery for customers outside Greater Accra. */
  outsideAccraStation?: boolean;
  /** A Greater Accra town from Relay's list. Its presence means "deliver with Relay". */
  relayArea?: string;
  relayDigital?: string;
  customerPhone: string;
}

export type ServerDeliveryQuote = CheckoutDeliveryQuote & {
  /** HTTP status for `error`: 400 for the customer to fix, 503 when Relay is unreachable. */
  status?: number;
  /** `relay_unavailable`: the shop switched Relay off; the browser moves the customer to other delivery. */
  code?: 'relay_unavailable';
  relay?: RelayOrderInfo;
};

/**
 * Prices delivery for an order on the server. Relay orders are quoted live by
 * Relay ("the quote is exactly what the delivery costs"); everything else uses
 * the merchant's own places and station rules, exactly as before.
 */
export async function quoteDeliveryForCheckout(
  input: CheckoutDeliveryInput,
  settings: DeliverySettings
): Promise<ServerDeliveryQuote> {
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

  if (!input.relayArea && !settings.otherDeliveryEnabled) {
    return {
      method: 'none',
      fee: 0,
      shippingCity: input.shippingCity,
      error: 'Other delivery is turned off. Choose Relay Dispatch or outside Accra station delivery.'
    };
  }

  if (!input.relayArea) {
    return quoteCheckoutDelivery({
      locationId: input.deliveryLocationId,
      region: input.shippingCity,
      requested: input.deliveryMethod
    }, settings);
  }

  const fail = (error: string, status = 400, code?: ServerDeliveryQuote['code']): ServerDeliveryQuote => (
    { method: 'none', fee: 0, shippingCity: input.shippingCity, error, status, ...(code ? { code } : {}) }
  );

  if (!settings.relay.enabled || !isRelayConfigured()) {
    return fail('Accra delivery is off right now. Please choose another delivery option.', 409, 'relay_unavailable');
  }
  if (!isValidGhanaPhone(formatGhanaPhone(input.customerPhone))) {
    return fail('Accra delivery needs a Ghana phone number for the rider. Please update your phone number.');
  }
  const urgent = input.deliveryMethod === 'urgent';
  if (urgent && !settings.relay.urgent) {
    return fail('Express delivery is not available right now. Please choose standard.');
  }
  const digital = normalizeGhanaPostAddress(input.relayDigital);
  if (digital === null) return fail('Check your GhanaPost GPS address, e.g. GA-123-4567.');

  try {
    const quote = await quoteRelay({ area: input.relayArea, urgent });
    return {
      method: 'relay',
      fee: quote.price,
      shippingCity: `${quote.area}, Greater Accra`,
      relay: {
        area: quote.area,
        ...(digital ? { digital } : {}),
        urgent,
        quotedPrice: quote.price,
        ...(quote.zone ? { zone: quote.zone } : {}),
        ...(quote.minutes !== null ? { minutes: quote.minutes } : {})
      }
    };
  } catch (error) {
    if (error instanceof RelayError && !error.retryable && error.code !== 'invalid_key' && error.code !== 'not_configured') {
      // unknown_area, outside_accra and the like: Relay's words are written for people.
      return fail(error.message);
    }
    console.error('[relay] Checkout quote failed:', error);
    return fail('Accra delivery is busy right now. Try again in a moment, or choose another delivery option.', 503);
  }
}
