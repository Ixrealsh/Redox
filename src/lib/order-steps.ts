import { isPhonePayment } from '@/lib/in-person-payment';
import { formatGhanaPhone, isValidGhanaPhone } from '@/lib/phone';
import type { Order } from '@/types/product';

/** One set of plain words for where an order is, used on every admin screen. */

export type Tone = 'todo' | 'moving' | 'good' | 'bad' | 'off';

type Placed = Pick<Order, 'status' | 'orderNumber' | 'paymentStatus' | 'deliveryMethod'>;

export function stepOf(order: Placed): { label: string; tone: Tone } {
  const pickup = order.deliveryMethod === 'store-pickup';
  switch (order.status) {
    case 'Cancelled':
      return { label: 'Cancelled', tone: 'bad' };
    case 'Delivered':
      return { label: pickup ? 'Collected' : 'Delivered', tone: 'good' };
    case 'Shipped':
      return { label: pickup ? 'Ready to collect' : 'Sent', tone: 'moving' };
    case 'Processing':
      return { label: 'Packing', tone: 'moving' };
    default:
      if (order.orderNumber) return { label: 'To pack', tone: 'todo' };
      return order.paymentStatus === 'unpaid' ? { label: 'Not paid yet', tone: 'off' } : { label: 'Payment failed', tone: 'bad' };
  }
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

/** All a button needs to do the next step from anywhere: a list, the search, Home. */
export interface QuickOrder {
  id: number;
  number: string;
  customer: string;
  status: string;
  next: NextStep | null;
  /** Not paid, and not one that pays on delivery: ask before it goes out. */
  owes: boolean;
  /** Sending it would text the customer, if those texts are on. */
  textsOnSend: boolean;
}

/** Null until it has a number: there is nothing to pack or print before that. */
export function quickOrder(order: Order): QuickOrder | null {
  if (!order.orderNumber) return null;
  return {
    id: order.id, number: order.orderNumber, customer: order.customerName || 'Walk-in customer', status: order.status, next: nextStep(order),
    owes: order.paymentStatus !== 'paid' && order.paymentMethod !== 'COD',
    // Relay texts the customers of its own pickup points.
    textsOnSend: !order.shippedSmsSent && order.deliveryMethod !== 'relay-pickup' && isValidGhanaPhone(formatGhanaPhone(order.customerPhone))
  };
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
