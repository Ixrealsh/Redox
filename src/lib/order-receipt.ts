import type { DeliveryMethod } from '@/lib/delivery';
import type { Order, OrderExtra, PaymentStatus } from '@/types/product';

/**
 * The view of an order that is safe to hand back to the browser.
 *
 * Internal bookkeeping — gateway responses, verification source, stock and SMS
 * claims, admin notes — stays on the server; the customer gets their receipt.
 */
export interface CustomerReceipt {
  id: number;
  /** "RD-123". Absent until the payment is confirmed: say so, don't invent one. */
  orderNumber?: string;
  reference?: string;
  items: Order['items'];
  totalQuantity: number;
  subtotal: number;
  serviceCharge: number;
  deliveryFee: number;
  deliveryMethod: DeliveryMethod;
  /** Carried by Relay Dispatch: a rider in Accra, or one of its pickup points. */
  relay?: { area: string; urgent: boolean };
  /** Printing, customisation and the like — the customer paid for these too. */
  extras: OrderExtra[];
  discount: number;
  /** What the customer knows the discount as. */
  discountName?: string;
  price: number;
  customerName: string;
  customerPhone: string;
  customerEmail: string;
  shippingAddress: string;
  shippingCity: string;
  paymentMethod: string;
  paymentStatus: PaymentStatus;
  paymentChannel?: string;
  paidAt?: string;
  amountPaid?: number;
  status: string;
  createdAt: string;
  /** Retained for the existing receipt UI, which reads these summaries. */
  productName: string;
  selectedColor: string;
  selectedSize: string;
}

export function toCustomerReceipt(order: Order): CustomerReceipt {
  return {
    id: order.id,
    orderNumber: order.orderNumber,
    reference: order.paymentReference || order.momoNumber,
    items: order.items,
    totalQuantity: order.totalQuantity,
    subtotal: order.subtotal,
    serviceCharge: order.serviceCharge,
    deliveryFee: order.deliveryFee || 0,
    deliveryMethod: order.deliveryMethod || 'none',
    ...(order.relay ? { relay: { area: order.relay.area, urgent: order.relay.urgent } } : {}),
    extras: order.extras,
    discount: order.discount,
    discountName: order.offer?.name,
    price: order.price,
    customerName: order.customerName,
    customerPhone: order.customerPhone,
    customerEmail: order.customerEmail,
    shippingAddress: order.shippingAddress,
    shippingCity: order.shippingCity,
    paymentMethod: order.paymentMethod,
    paymentStatus: order.paymentStatus,
    paymentChannel: order.paymentChannel,
    paidAt: order.paidAt,
    amountPaid: order.amountPaid,
    status: order.status,
    createdAt: order.createdAt,
    productName: order.productName,
    selectedColor: order.selectedColor,
    selectedSize: order.selectedSize
  };
}
