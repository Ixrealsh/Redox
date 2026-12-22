import { randomUUID } from 'node:crypto';
import { authorizeBot, readBotQuote, signBotQuote } from '@/lib/bot-integration';
import { adminOrderSchema, resolveDiscount, sumOrderExtras } from '@/lib/order-schema';
import { priceOrderDraft } from '@/lib/order-pricing';
import { quoteDeliveryForCheckout } from '@/lib/checkout-delivery';
import { getDeliverySettings } from '@/lib/delivery-settings-db';
import { createAdminOrder } from '@/lib/create-admin-order';
import { findDbOrdersByCustomerName, getDbOrderByPublicReference } from '@/lib/catalog-db';
import { toCustomerReceipt } from '@/lib/order-receipt';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

export async function GET(request: Request) {
  const denied = authorizeBot(request); if (denied) return denied;
  const params = new URL(request.url).searchParams;
  const reference = (params.get('reference') || '').trim();
  const name = (params.get('name') || '').trim();
  if ((Boolean(name) === Boolean(reference)) || reference.length > 100 || name.length > 100 || (name && name.length < 2)) return reply({ error: 'Send an order number, ID or customer name (at least 2 letters).' }, 400);
  try {
    if (name) {
      const orders = await findDbOrdersByCustomerName(name);
      if (!orders.length) return reply({ error: 'No orders found for that name.' }, 404);
      if (orders.length === 1) return reply({ order: toCustomerReceipt(orders[0]) });
      return reply({ matches: orders.slice(0, 5).map(order => ({ id: order.id, orderNumber: order.orderNumber ?? null, customerName: order.customerName, status: order.status, paymentStatus: order.paymentStatus, price: order.price, createdAt: order.createdAt })), hasMore: orders.length > 5 });
    }
    const id = /^(?:#?RD-)?(\d+)$/i.exec(reference);
    const order = await getDbOrderByPublicReference(id ? `RD-${id[1]}` : reference);
    return order ? reply({ order: toCustomerReceipt(order) }) : reply({ error: 'Order not found.' }, 404);
  } catch { return reply({ error: 'Order lookup unavailable.' }, 503); }
}

export async function POST(request: Request) {
  const denied = authorizeBot(request); if (denied) return denied;
  try {
    const body = await request.json();
    if (body.action === 'confirm') {
      if (body.customerConfirmed !== true || body.paymentReceived !== true) return reply({ error: 'Confirm customer details and money received first.' }, 400);
      const quote = readBotQuote(String(body.token || ''));
      if (typeof body.sendSmsNow !== 'boolean') return reply({ error: 'Choose whether to send the confirmation SMS.' }, 400);
      if (!quote.input || quote.kind === 'location') return reply({ error: 'Invalid order preview.' }, 400);
      if (body.sendSmsNow && !quote.input.customerPhone) return reply({ error: 'Add a Ghana phone number to send SMS.' }, 400);
      const input = { ...quote.input, sendSmsNow: body.sendSmsNow };
      const response = await createAdminOrder(new Request(request.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) }), quote.total, quote.separateDelivery === true);
      const result = await response.json();
      return reply(result.order ? { success: result.success, duplicate: result.duplicate, order: toCustomerReceipt(result.order), smsSent: result.smsSent, smsDeferred: result.order.smsDeferred } : result, response.status);
    }
    if (body.action !== 'preview') return reply({ error: 'Unknown action.' }, 400);
    let orderInput = body.order;
    let destination;
    if (orderInput?.deliveryMode !== 'pickup') {
      if (!body.locationToken || body.locationConfirmed !== true) return reply({ error: 'Choose and confirm the delivery town/city and region first.', code: 'location_required' }, 400);
      const chosen = readBotQuote(String(body.locationToken));
      if (chosen.kind !== 'location') return reply({ error: 'Choose the delivery location again.' }, 400);
      destination = chosen.location;
      if (typeof orderInput.shippingAddress !== 'string' || orderInput.shippingAddress.trim().length < (destination.deliveryMode === 'outside-accra' ? 2 : 5)) return reply({ error: 'Add the delivery street/landmark or receiving station.' }, 400);
      const place = [...new Set([destination.town, destination.city].filter(Boolean))].join(', ');
      orderInput = { ...orderInput, deliveryMode: destination.deliveryMode, shippingCity: destination.region, deliveryLocationId: destination.deliveryLocationId, relayArea: destination.relayArea,
        relayDigital: destination.deliveryMode === 'relay' ? orderInput.relayDigital : undefined,
        relayLandmark: destination.deliveryMode === 'relay' ? orderInput.relayLandmark : undefined,
        shippingAddress: [place, orderInput.shippingAddress].filter(Boolean).join(' — ') };
    }
    const parsed = adminOrderSchema.safeParse({ ...orderInput, clientRequestId: `telegram-${randomUUID()}`, paidNow: true, allowOutOfStock: false, phonePayment: undefined, fulfilmentStatus: 'Pending', sendSmsNow: undefined, expectedDeliveryFee: orderInput?.expectedDeliveryFee ?? 0 });
    if (!parsed.success) return reply({ error: parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ') }, 400);
    const input = parsed.data;
    if (input.paymentMethod === 'COD') return reply({ error: 'Choose how payment was received: CASH, MOMO or BANK.' }, 400);
    if (!input.customerName || (input.paymentMethod === 'MOMO' && !input.momoNetwork)) return reply({ error: 'Provide customer name and the Mobile Money network when applicable.' }, 400);
    const pricing = await priceOrderDraft(input.items, { applyServiceCharge: false });
    if (!pricing.ok) return reply({ error: pricing.error }, pricing.status);
    const delivery = input.deliveryMode === 'pickup' ? { fee: 0 } : await quoteDeliveryForCheckout({ ...input, outsideAccraStation: input.deliveryMode === 'outside-accra' }, await getDeliverySettings());
    if ('error' in delivery && delivery.error) return reply({ error: delivery.error }, 400);
    const separateDelivery = body.separateDelivery === true;
    if (separateDelivery && input.deliveryMode !== 'outside-accra') {
      return reply({ error: 'Separate delivery payment is available for station delivery only.' }, 400);
    }
    if (separateDelivery) delivery.fee = 0;
    input.expectedDeliveryFee = delivery.fee;
    const subtotal = pricing.draft.subtotal;
    const extras = sumOrderExtras(input.extras);
    const discount = resolveDiscount(subtotal + extras + delivery.fee, input.discountType, input.discountValue);
    const total = Math.round((subtotal + extras + delivery.fee - discount) * 100) / 100;
    const expires = Date.now() + 15 * 60 * 1000;
    return reply({ smsChoice: true, token: signBotQuote({ input, total, expires, separateDelivery }), separateDelivery, expires, input, destination, items: pricing.draft.items, subtotal, extras, discount, deliveryFee: delivery.fee, total, currency: 'GHS' });
  } catch { return reply({ error: 'Could not process the order. The preview may have expired; check existing orders before preparing a new one.' }, 400); }
}
