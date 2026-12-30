import { isPhonePayment } from '@/lib/in-person-payment';
import { effectiveUnitPrice, quantityByProduct, type WholesalePriceable } from '@/lib/wholesale';
import type { Order, OrderItem } from '@/types/product';

/** The rules for changing an order that is already saved. The form and the server both read them here. */

/** Why the items, the charges and the discount stay as they are. Null when the order can be changed, whatever step it is in. */
export function whyNotEditable(order: Pick<Order, 'source' | 'paymentReference' | 'paymentStatus'>): string | null {
  if (order.source !== 'admin') return 'Ordered on the website, so the items stay as the customer chose them.';
  if (isPhonePayment(order.paymentReference)) return 'A MoMo request was sent for this amount, so the items stay as they are.';
  if (order.paymentStatus !== 'paid' && order.paymentStatus !== 'unpaid') return 'The money went back, so this order stays as it is.';
  return null;
}

type Pieces = Pick<OrderItem, 'productSlug' | 'color' | 'size' | 'quantity'>;
const written = (pieces: Pieces[]) => pieces.map((piece) => [piece.productSlug, piece.color, piece.size, piece.quantity].join('\n')).sort().join('\n\n');
export const samePieces = (one: Pieces[], other: Pieces[]): boolean => written(one) === written(other);

export type Sold = Map<string, { unitPrice: number; quantity: number }>;
/** What each product was sold at, and how many of it. */
export function soldAt(items: Pick<OrderItem, 'productSlug' | 'quantity' | 'unitPrice'>[]): Sold {
  const counts = quantityByProduct(items);
  return new Map(items.map((item) => [item.productSlug, { unitPrice: item.unitPrice, quantity: counts.get(item.productSlug)! }]));
}

/**
 * A new price in the shop never changes an order that is already made: its
 * pieces keep the price they were sold at, until a bulk price starts or stops.
 */
export function editedUnitPrice(product: WholesalePriceable, quantity: number, sold: ReturnType<Sold['get']>): number {
  const today = effectiveUnitPrice(product, quantity);
  return sold && today === effectiveUnitPrice(product, sold.quantity) ? sold.unitPrice : today;
}
