import { z } from 'zod';
import { createPhonePaymentSchema } from './in-person-payment.ts';
import type { RequestedLine } from '@/lib/order-pricing';
import { formatGhanaPhone, isValidGhanaPhone } from './phone.ts';
import { GHANA_REGIONS } from './delivery.ts';
import { normalizeGhanaPostAddress, parseRelayLandmark } from './relay-shared.ts';

/** Shared request validation for every route that can create an order. */

export const orderItemSchema = z.object({
  productId: z.string().optional(),
  productSlug: z.string().optional(),
  variantId: z.string().optional(),
  color: z.string().min(1).max(100),
  size: z.string().min(1).max(50),
  quantity: z.number().int().min(1).max(99)
});

/**
 * A non-product charge. The amount is set by the merchant rather than priced
 * from a catalogue, so it is capped and rounded here — this is the only figure
 * on an order the server cannot check against anything else.
 */
export const orderExtraSchema = z.object({
  label: z.string().trim().min(1).max(80),
  amount: z.number().positive().max(1_000_000)
});

/** A landmark from Relay's list. Only its name and spot are taken; the price is asked for again. */
const relayLandmarkSchema = z.unknown().transform((value, ctx) => {
  const landmark = parseRelayLandmark(value);
  if (landmark) return landmark;
  ctx.addIssue({ code: 'custom', message: 'Choose the landmark again.' });
  return z.NEVER;
});

export const customerSchema = z.object({
  customerName: z.string().trim().min(2).max(255),
  customerPhone: z.string().trim().min(8).max(100),
  customerEmail: z.string().trim().email().max(255),
  // 2, not 5: outside Accra the customer gives only their town (e.g. "Aflao").
  shippingAddress: z.string().trim().min(2).max(500),
  shippingCity: z.string().trim().min(2).max(255),
  deliveryMethod: z.enum(['standard', 'urgent']).optional(),
  outsideAccraStation: z.boolean().optional(),
  /** Collect from the shop's own store. Free; the store's address is written server-side. */
  storePickup: z.boolean().optional(),
  /** A town from the merchant's delivery list. Its price is looked up server-side. */
  deliveryLocationId: z.string().trim().min(1).max(60).optional(),
  /** A Greater Accra town for a Relay Dispatch rider. Priced live by Relay, server-side. */
  relayArea: z.string().trim().min(2).max(120).optional(),
  /** Optional GhanaPost GPS address for the rider. */
  relayDigital: z.string().trim().max(20).optional(),
  relayLandmark: relayLandmarkSchema.optional(),
  /** A Relay pickup point, and the version of its details the customer agreed to. */
  relayPoint: z.object({
    id: z.string().trim().min(1).max(64),
    version: z.string().trim().min(1).max(64)
  }).optional()
});

const basketShape = {
  // Legacy single-product form, still accepted so an already-open tab keeps working.
  productId: z.string().optional(),
  productName: z.string().optional(),
  productSlug: z.string().optional(),
  selectedColor: z.string().optional(),
  selectedSize: z.string().optional(),
  quantity: z.number().int().min(1).max(99).optional(),
  /** Client-supplied price is ignored; the server prices every line from the DB. */
  price: z.number().positive().optional(),
  items: z.array(orderItemSchema).min(1).max(50).optional()
};

function requireBasket(data: any, ctx: z.RefinementCtx) {
  if (data.items?.length) return;
  if (!data.productSlug || !data.selectedColor || !data.selectedSize) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Provide an items array, or productSlug + selectedColor + selectedSize.'
    });
  }
}

/** Body accepted by `POST /api/checkout/initialize`. */
export const checkoutInitSchema = customerSchema.extend({
  ...basketShape,
  expectedDeliveryFee: z.number().finite().min(0).max(10000).optional(),
  /** What the customer typed, and the discount on their screen. The server works out its own. */
  discountCode: z.string().trim().max(40).optional(),
  expectedDiscount: z.number().finite().min(0).max(1_000_000).optional(),
  clientRequestId: z.string().trim().min(8).max(80).optional()
}).superRefine(requireBasket);

/** Body accepted by `POST /api/orders` (COD / MOMO, plus the legacy card path). */
export const directOrderSchema = customerSchema
  .extend({
    ...basketShape,
    paymentMethod: z.enum(['COD', 'MOMO', 'PAYSTACK']),
    momoNetwork: z.enum(['MTN', 'Telecel', 'AT']).optional(),
    momoNumber: z.string().max(120).optional(),
    paymentReference: z.string().max(120).optional()
  })
  .superRefine(requireBasket);

/**
 * Body accepted by `POST /api/admin/orders/create` — an order the merchant
 * recorded by hand for someone standing in front of them.
 *
 * Collection allows blank customer details; delivery requires a recipient and
 * destination, validated by adminDeliverySchema below.
 *
 * The money fields are inputs to a calculation, never the calculation's result.
 * The server prices every line from the database and works the discount out
 * itself, exactly as it does for a customer's own checkout.
 */
const adminOrderBaseSchema = z.object({
  customerName: z.string().trim().max(255).optional().default(''),
  customerPhone: z.string().trim().max(100).refine(
    (phone) => !phone || isValidGhanaPhone(formatGhanaPhone(phone)),
    'Enter a valid Ghanaian phone number.'
  ).optional().default(''),
  sendSmsNow: z.boolean().optional(),
  /** Collection at the shop's own store (deliveryMode "pickup"): the store's address goes on the order. */
  storePickup: z.boolean().optional(),
  customerEmail: z.union([z.string().trim().email().max(255), z.literal('')]).optional().default(''),
  shippingAddress: z.string().trim().max(500).optional().default(''),
  shippingCity: z.string().trim().max(255).optional().default(''),
  // Unlike the storefront, there is no single-product fallback shape here, so
  // every line must name its own product.
  items: z.array(orderItemSchema.extend({ productSlug: z.string().trim().min(1).max(255) })).min(1).max(50),

  /** True when the money is already in hand; false for pay-on-delivery. */
  paidNow: z.boolean(),
  paymentMethod: z.enum(['CASH', 'MOMO', 'BANK', 'COD']),
  momoNetwork: z.enum(['MTN', 'Telecel', 'AT']).optional(),

  phonePayment: createPhonePaymentSchema.optional(),

  /** Printing, customisation and other work that is not a catalogue piece. */
  extras: z.array(orderExtraSchema).max(20).optional(),

  discountType: z.enum(['amount', 'percent']).optional(),
  discountValue: z.number().nonnegative().max(1_000_000).optional(),
  /** A discount from the admin (lib/discounts.ts), instead of one typed in by hand. */
  offerId: z.number().int().positive().optional(),
  /** What the seller saw come off, when it is one of the running discounts. */
  expectedDiscount: z.number().finite().min(0).max(1_000_000).optional(),

  /** Sells a variant the catalogue believes is sold out. */
  allowOutOfStock: z.boolean().optional(),
  fulfilmentStatus: z.enum(['Pending', 'Processing', 'Shipped', 'Delivered']).optional(),
  note: z.string().trim().max(400).optional().default(''),

  /** Idempotency key. The same key can only ever produce one order. */
  clientRequestId: z.string().trim().min(8).max(80)
});

/** Creating an order always requires an explicit delivery or collection choice. */
export const adminDeliverySchema = z.object({
  deliveryMode: z.enum(['relay', 'standard', 'outside-accra', 'pickup']),
  deliveryMethod: customerSchema.shape.deliveryMethod,
  deliveryLocationId: customerSchema.shape.deliveryLocationId,
  relayArea: customerSchema.shape.relayArea,
  relayDigital: customerSchema.shape.relayDigital,
  relayLandmark: customerSchema.shape.relayLandmark,
  expectedDeliveryFee: z.number().finite().min(0).max(10000),
  customerName: adminOrderBaseSchema.shape.customerName,
  customerPhone: adminOrderBaseSchema.shape.customerPhone,
  shippingAddress: adminOrderBaseSchema.shape.shippingAddress,
  shippingCity: adminOrderBaseSchema.shape.shippingCity
}).superRefine((input, ctx) => {
  const issue = (field: string, message: string) => ctx.addIssue({ code: 'custom', path: [field], message });
  if (input.deliveryMode !== 'relay' && (input.relayArea || input.relayDigital || input.relayLandmark)) {
    issue('relayArea', 'Choose Relay Dispatch to use a Relay area.');
  }
  if (input.deliveryMode !== 'standard' && input.deliveryLocationId) {
    issue('deliveryLocationId', 'Choose other delivery to use a listed place.');
  }
  if (input.deliveryMode === 'pickup') {
    if (input.expectedDeliveryFee !== 0 || input.deliveryMethod === 'urgent') issue('deliveryMode', 'Collection has no delivery charge or express option.');
    return;
  }
  if (input.customerName.length < 2) issue('customerName', 'Enter the recipient’s full name for delivery.');
  if (!isValidGhanaPhone(formatGhanaPhone(input.customerPhone))) issue('customerPhone', 'Enter the recipient’s Ghanaian phone number for delivery.');
  if (input.deliveryMode === 'outside-accra') {
    if (input.shippingAddress.length < 2) issue('shippingAddress', 'Enter the recipient’s town.');
  } else if (input.shippingAddress.length < 5) {
    issue('shippingAddress', 'Enter an address or landmark with at least 5 characters.');
  }
  if (input.deliveryMode === 'relay') {
    if (!input.relayArea) issue('relayArea', 'Choose the recipient’s Relay area.');
    if (normalizeGhanaPostAddress(input.relayDigital) === null) issue('relayDigital', 'Check the GhanaPost GPS address, e.g. GA-123-4567.');
  } else if (!input.deliveryLocationId) {
    if (!(GHANA_REGIONS as readonly string[]).includes(input.shippingCity)) issue('shippingCity', 'Choose the recipient’s region.');
    if (input.deliveryMode === 'outside-accra' && input.shippingCity === 'Greater Accra') issue('shippingCity', 'Choose a region outside Greater Accra.');
  }
  if (input.deliveryMode === 'outside-accra' && input.deliveryMethod === 'urgent') issue('deliveryMethod', 'Outside Accra station delivery uses standard speed.');
});

export const adminOrderSchema = adminOrderBaseSchema.and(adminDeliverySchema).superRefine((input, ctx) => {
  if (!input.phonePayment) return;
  const issue = (field: string, message: string) => ctx.addIssue({ code: 'custom', path: [field], message });
  if (input.paidNow || input.paymentMethod !== 'MOMO') issue('paymentMethod', 'A phone request requires unpaid Mobile Money.');
  if (!isValidGhanaPhone(formatGhanaPhone(input.customerPhone))) issue('customerPhone', 'Enter the customer’s Ghanaian Mobile Money number.');
  if (input.fulfilmentStatus && input.fulfilmentStatus !== 'Pending') issue('fulfilmentStatus', 'Wait for payment before fulfilment.');
});

// Editing an existing order retains its saved delivery method and fee.
export const adminOrderEditSchema = adminOrderBaseSchema.omit({ clientRequestId: true, sendSmsNow: true, paidNow: true, paymentMethod: true, momoNetwork: true, phonePayment: true });

export type CheckoutInitInput = z.infer<typeof checkoutInitSchema>;
export type DirectOrderInput = z.infer<typeof directOrderSchema>;
export type AdminOrderInput = z.infer<typeof adminOrderSchema>;

/**
 * Adds up the non-product charges, rounded to the cent.
 *
 * Shared by the form and the server so the figure the merchant reads to a
 * customer is the figure that is charged.
 */
export function sumOrderExtras(extras: { amount: number }[] | undefined | null): number {
  if (!Array.isArray(extras) || extras.length === 0) return 0;

  const total = extras.reduce((sum, extra) => {
    const amount = Number(extra?.amount);
    return Number.isFinite(amount) && amount > 0 ? sum + amount : sum;
  }, 0);

  return Math.round(total * 100) / 100;
}

/**
 * Works out what comes off an order total.
 *
 * Lives here, next to the schema, because it is part of validating the request:
 * a percentage is resolved against the server's own subtotal, and the result can
 * never exceed it — an order can be free, never negative.
 */
export function resolveDiscount(
  subtotal: number,
  type: 'amount' | 'percent' | undefined,
  value: number | undefined
): number {
  if (!value || value <= 0 || !Number.isFinite(value)) return 0;

  const raw = type === 'percent' ? (subtotal * Math.min(value, 100)) / 100 : value;
  const rounded = Math.round(raw * 100) / 100;

  return Math.min(Math.max(rounded, 0), subtotal);
}

/** Flattens either basket shape into the line list the pricing engine expects. */
export function toRequestedLines(data: {
  items?: { productSlug?: string; color: string; size: string; quantity: number }[];
  productSlug?: string;
  selectedColor?: string;
  selectedSize?: string;
  quantity?: number;
}): RequestedLine[] {
  if (data.items?.length) {
    return data.items.map((item) => ({
      productSlug: item.productSlug || data.productSlug || '',
      color: item.color,
      size: item.size,
      quantity: item.quantity
    }));
  }

  return [
    {
      productSlug: data.productSlug || '',
      color: (data.selectedColor || '').split(',')[0]!.trim(),
      size: data.selectedSize || '',
      quantity: data.quantity ?? 1
    }
  ];
}
