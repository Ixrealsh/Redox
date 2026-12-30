import { isPhonePayment } from '@/lib/in-person-payment';
import { formatGhanaPhone, isValidGhanaPhone } from '@/lib/phone';
import { isRelayOrderActive } from '@/lib/relay-shared';
import { ORDER_STATUSES, type Order, type OrderStatus } from '@/types/product';

/** One set of plain words for where an order is, used on every admin screen. */

export type Tone = 'todo' | 'moving' | 'good' | 'bad' | 'off';

type Placed = Pick<Order, 'status' | 'orderNumber' | 'paymentStatus' | 'deliveryMethod'>;

const NAMES: Record<OrderStatus, { label: string; tone: Tone }> = {
  'Awaiting Payment': { label: 'Waiting for payment', tone: 'off' },
  Pending: { label: 'To pack', tone: 'todo' },
  Processing: { label: 'Packing', tone: 'moving' },
  Shipped: { label: 'Sent', tone: 'moving' },
  Delivered: { label: 'Delivered', tone: 'good' },
  Cancelled: { label: 'Cancelled', tone: 'bad' },
  'Payment Failed': { label: 'Payment failed', tone: 'bad' }
};
/** A customer who comes to the store reads two of them differently. */
const AT_THE_STORE: Partial<Record<OrderStatus, string>> = { Shipped: 'Ready to collect', Delivered: 'Collected' };

const named = (status: OrderStatus, pickup: boolean) => ({ ...NAMES[status], label: (pickup && AT_THE_STORE[status]) || NAMES[status].label });

/** Every step an order can be put in by hand, in order. */
export const stepChoices = (pickup = false): { status: OrderStatus; label: string; tone: Tone }[] => ORDER_STATUSES.map((status) => ({ status, ...named(status, pickup) }));

export function stepOf(order: Placed): { label: string; tone: Tone } {
  const status = (ORDER_STATUSES as readonly string[]).includes(order.status) ? (order.status as OrderStatus) : 'Pending';
  // Nobody packs a checkout without a number, whatever its step says.
  if (!order.orderNumber && ['Awaiting Payment', 'Pending', 'Payment Failed'].includes(status)) {
    return order.paymentStatus === 'unpaid' ? { label: 'Not paid yet', tone: 'off' } : { label: 'Payment failed', tone: 'bad' };
  }
  return named(status, order.deliveryMethod === 'store-pickup');
}

export function moneyOf(order: Pick<Order, 'paymentStatus' | 'paymentMethod'>): { label: string; tone: Tone } {
  switch (order.paymentStatus) {
    case 'paid':
      return { label: 'Paid', tone: 'good' };
    case 'refunded':
      return { label: 'Refunded', tone: 'off' };
    case 'failed':
      return { label: 'Payment failed', tone: 'bad' };
    case 'abandoned':
      return { label: 'Left without paying', tone: 'off' };
    default:
      return order.paymentMethod === 'COD' ? { label: 'Pays on delivery', tone: 'todo' } : { label: 'Not paid', tone: 'todo' };
  }
}

export function paidWith(order: Pick<Order, 'paymentMethod' | 'paymentChannel' | 'momoNetwork' | 'paymentReference'>): string {
  switch (order.paymentMethod) {
    case 'PAYSTACK':
      return order.paymentChannel === 'card' ? 'Card' : isPhonePayment(order.paymentReference) ? 'MoMo request' : order.paymentChannel?.startsWith('mobile') ? 'Mobile money' : 'Paystack';
    case 'COD':
      return 'Cash on delivery';
    case 'CASH':
      return 'Cash';
    case 'BANK':
      return 'Bank transfer';
    case 'MOMO':
      return order.momoNetwork ? `${order.momoNetwork} MoMo` : 'Mobile money';
    default:
      return order.paymentMethod || '';
  }
}

/** The one thing to do next with an order, if there is one. */
export type NextStep = { action: 'print' | 'send' | 'deliver'; label: string; /** The same, for a small button in a list. */ short: string; status: 'Processing' | 'Shipped' | 'Delivered' };

export function nextStep(order: Placed): NextStep | null {
  const pickup = order.deliveryMethod === 'store-pickup';
  if (order.status === 'Pending' && order.orderNumber) return { action: 'print', label: 'Print slip and pack', short: 'Print slip', status: 'Processing' };
  if (order.status === 'Processing') return { action: 'send', label: pickup ? 'Ready to collect' : 'Mark as sent', short: pickup ? 'Mark ready' : 'Mark sent', status: 'Shipped' };
  if (order.status === 'Shipped') return { action: 'deliver', label: pickup ? 'Mark as collected' : 'Mark as delivered', short: pickup ? 'Mark collected' : 'Mark delivered', status: 'Delivered' };
  return null;
}

/** What has to be known, and said, before an order is moved by hand. */
export interface Movable {
  id: number;
  /** None until it is paid or being packed. */
  number: string | null;
  customer: string;
  status: string;
  pickup: boolean;
  /** Not paid, and not one that pays on delivery: ask before it goes out. */
  owes: boolean;
  /** Sending it would text the customer, if those texts are on. */
  textsOnSend: boolean;
  /** The money to give back if it is cancelled. */
  paid: number;
  /** Its pieces are out of stock because of it. */
  holds: boolean;
  /** A Relay rider or pickup point is busy with it. */
  rider: boolean;
}

/** All a button needs to do the next step from anywhere: a list, the search, Home. */
export interface QuickOrder extends Movable {
  number: string;
  next: NextStep | null;
}

export function movable(order: Order): Movable {
  return {
    id: order.id, number: order.orderNumber ?? null, customer: order.customerName || 'Walk-in customer', status: order.status, pickup: order.deliveryMethod === 'store-pickup',
    owes: order.paymentStatus !== 'paid' && order.paymentMethod !== 'COD',
    // Relay texts the customers of its own pickup points.
    textsOnSend: !order.shippedSmsSent && order.deliveryMethod !== 'relay-pickup' && isValidGhanaPhone(formatGhanaPhone(order.customerPhone)),
    paid: order.paymentStatus === 'paid' ? order.amountPaid ?? order.price : 0,
    holds: order.stockReserved && !order.stockReleased,
    rider: isRelayOrderActive(order.relay)
  };
}

/** Where an order opens: in the list, with everything under it. One without a number has only its own page. */
export const orderHref = (order: { id: number; number?: string | null }): string => (order.number ? `/admin/orders?q=${encodeURIComponent(order.number)}` : `/admin/orders/${order.id}`);

/** Null until it has a number: there is nothing to pack or print before that. */
export function quickOrder(order: Order): QuickOrder | null {
  return order.orderNumber ? { ...movable(order), number: order.orderNumber, next: nextStep(order) } : null;
}

/** The text a customer should have had and did not: that it went out, or that a sale written down for them is confirmed. */
export function missingText(order: Order): 'sent' | 'confirmed' | null {
  if (!isValidGhanaPhone(formatGhanaPhone(order.customerPhone))) return null;
  if (order.status === 'Shipped' && !order.shippedSmsSent && order.deliveryMethod !== 'relay-pickup') return 'sent';
  return order.source === 'admin' && !order.smsSent && order.orderNumber && order.status !== 'Cancelled' ? 'confirmed' : null;
}

export type MadeBy = { id: string | null; name: string; kind: 'person' | 'bot' | 'customer' | 'unknown' };

/** Who made an order. What was never written down is said to be so, never guessed. */
export function madeBy(row: { source?: string; created_by_id?: string | null; created_by_name?: string | null; client_request_id?: string | null }): MadeBy {
  if (row.created_by_name) return { id: row.created_by_id ?? null, name: row.created_by_name, kind: row.created_by_id?.startsWith('bot:') ? 'bot' : 'person' };
  if (row.source !== 'admin') return { id: null, name: 'Customer, on the website', kind: 'customer' };
  // The bot's orders have always carried this key.
  if (row.client_request_id?.startsWith('wa-order-')) return { id: 'bot:whatsapp', name: 'WhatsApp bot', kind: 'bot' };
  return { id: null, name: 'Not recorded', kind: 'unknown' };
}
