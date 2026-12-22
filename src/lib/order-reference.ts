/**
 * Order numbers.
 *
 * An order only gets its public number (RD-123) once it is confirmed: the
 * payment cleared, the shop recorded it as cash on delivery, or the admin
 * started fulfilling it. A checkout whose payment is pending, failed or was
 * abandoned has no number at all, so customers and staff never see a number
 * that does not stand for a real sale. The database hands numbers out in
 * order, with no gaps (see order-number-sql.ts); this file holds the rules the
 * code needs to agree with it.
 */

/** Only the complete public order number may be used as a numeric lookup. */
export function parsePublicOrderId(reference: string): number | null {
  const match = /^#?RD-(\d+)$/i.exec(reference.trim());
  if (!match) return null;
  const id = Number(match[1]);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/** "RD-123" for a stored number; undefined for an order that has none yet. */
export function formatOrderNumber(value: unknown): string | undefined {
  if (value === null || value === undefined || value === '') return undefined;
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? `RD-${number}` : undefined;
}

/**
 * Whether an order has earned its number. Mirrors `order_earns_number` in
 * order-number-sql.ts, which is what actually assigns it.
 */
export function earnsOrderNumber(order: { paymentStatus?: string; paymentMethod?: string; status?: string }): boolean {
  if (order.paymentStatus === 'paid' || order.paymentStatus === 'refunded') return true;
  // Cash on delivery is agreed up front: nothing is waiting on a gateway.
  if (order.paymentStatus === 'unpaid' && order.paymentMethod === 'COD') return true;
  // The admin chose to fulfil it, which confirms it.
  return ['Processing', 'Shipped', 'Delivered'].includes(order.status || '');
}

interface Labelled {
  id: number;
  orderNumber?: string;
  paymentReference?: string;
  momoNumber?: string;
}

/**
 * How to name an order to staff: "#RD-123", or, before it has a number,
 * "unconfirmed checkout …A1B2C3" from its payment reference.
 */
export function orderLabel(order: Labelled): string {
  if (order.orderNumber) return `#${order.orderNumber}`;
  const reference = order.paymentReference || order.momoNumber;
  return reference ? `unconfirmed checkout …${reference.slice(-6)}` : 'unconfirmed checkout';
}

/** For server logs: the number when there is one, the row id when there is not. */
export function orderLogLabel(order: Pick<Labelled, 'id' | 'orderNumber'>): string {
  return order.orderNumber ? `#${order.orderNumber}` : `unnumbered order (row ${order.id})`;
}

/**
 * What a customer can quote or track with: the order number, or before it has
 * one, the payment reference (tracking accepts both).
 */
export function customerOrderRef(order: Labelled): string {
  return order.orderNumber || order.paymentReference || order.momoNumber || '';
}
