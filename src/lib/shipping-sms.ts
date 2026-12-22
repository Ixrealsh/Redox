import type { Order } from '@/types/product';

/** Keep this message plain ASCII so Hubtel bills it as GSM-7. */
export function buildShippedSms(
  order: Pick<Order, 'id'> & { deliveryMethod?: string; relay?: { trackingUrl?: string } }
): string {
  // Collected from the shop's own store: "shipped" would send nobody anywhere.
  // The tracking page shows the store's address, hours and map link.
  if (order.deliveryMethod === 'store-pickup') {
    return `REDOXDESIGNX: Order RD-${order.id} is ready! Collect it at our store and show this text. ` +
      `Address & hours: redoxdesignx.com/track-order?ref=RD-${order.id}`;
  }
  // A Relay rider has it: the customer's own live tracking link beats a phone call.
  const trackingUrl = order.relay?.trackingUrl;
  if (trackingUrl && /^https:\/\/[\x21-\x7E]+$/.test(trackingUrl) && trackingUrl.length <= 70) {
    return `REDOXDESIGNX: Order RD-${order.id} is on its way with a Relay Dispatch rider. ` +
      `Track it live: ${trackingUrl}`;
  }
  return `REDOXDESIGNX: Order RD-${order.id} has shipped. ` +
    'Please expect a call from our delivery team to arrange delivery. ' +
    `Track: redoxdesignx.com/track-order?ref=RD-${order.id}`;
}
