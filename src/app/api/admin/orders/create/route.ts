import { NextResponse } from 'next/server';
import { getAdminEmail, requireAdminSession } from '@/lib/admin-auth';
import { randomBytes } from 'node:crypto';
import { isPhonePayment, isSameOriginJson, resolvePhonePaymentEmail } from '@/lib/in-person-payment';
import { isPaystackConfigured } from '@/lib/paystack-server';
import { sendClaimedPhonePayment } from '@/lib/phone-payment-service';
import { createDbOrderWithStock, findDbOrderByClientRequestId } from '@/lib/catalog-db';
import { isDbConfigured } from '@/lib/db';
import { priceOrderDraft } from '@/lib/order-pricing';
import { adminOrderSchema, resolveDiscount, sumOrderExtras } from '@/lib/order-schema';
import { notifyOrderOnce } from '@/lib/payment-service';
import { formatGhanaPhone, isValidGhanaPhone } from '@/lib/phone';
import { deliveryFeeChanged, quoteDeliveryForCheckout, type ServerDeliveryQuote } from '@/lib/checkout-delivery';
import { getDeliverySettings } from '@/lib/delivery-settings-db';
import { queueRelayDispatch } from '@/lib/relay-dispatch';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** How the money arrived, in the vocabulary the rest of the panel already uses. */
const PAYMENT_CHANNELS: Record<string, string> = {
  CASH: 'cash',
  MOMO: 'mobile_money',
  BANK: 'bank_transfer',
  COD: 'cash_on_delivery'
};

/**
 * Postgres reports a violated unique constraint as SQLSTATE 23505. The message
 * is matched too, because driver error shapes are not guaranteed across versions
 * and getting this wrong would turn a duplicate into a phantom failure.
 */
function isUniqueViolation(error: any): boolean {
  if (error?.code === '23505') return true;
  const message = String(error?.message || '').toLowerCase();
  return message.includes('duplicate key') || message.includes('client_request_id');
}

/**
 * Creates an order the merchant took by hand.
 *
 * Prices come from the database and the row is saved before any gateway call.
 * A Mobile Money request stays unpaid until independently verified; manual
 * receipts retain their existing payment and confirmation behavior. The
 * resulting order is indistinguishable from a web order everywhere it is read:
 * the orders table, the printed slip, the track-order page.
 *
 * Two things are deliberately not trusted from the browser: the prices (every
 * line is priced from the catalogue) and the discount (a percentage is resolved
 * against the server's own subtotal and can never exceed it).
 */
export async function POST(request: Request) {
  // No rate limit: this sits behind the admin session, and a merchant serving a
  // queue of customers must never be throttled mid-sale.
  const authError = await requireAdminSession();
  if (authError) return authError;
  if (!isSameOriginJson(request)) {
    return NextResponse.json({ error: 'A same-origin JSON request is required.' }, { status: 403 });
  }

  try {
    const body = await request.json().catch(() => null);
    const parsed = adminOrderSchema.safeParse(body);

    if (!parsed.success) {
      console.error('Invalid admin order payload:', parsed.error.format());
      const firstIssue = parsed.error.issues[0];
      return NextResponse.json(
        {
          error: firstIssue
            ? `${firstIssue.path.join('.') || 'Request'}: ${firstIssue.message}`
            : 'Please check the order details and try again.'
        },
        { status: 400 }
      );
    }

    const input = parsed.data;
    if (!isDbConfigured) {
      return NextResponse.json({ error: 'Database is unavailable. The order was not created.' }, { status: 503 });
    }

    // 1. IDEMPOTENCY. A double-tapped button, or a retry after the connection
    //    dropped mid-request, must never mint a second order or take the stock
    //    out twice. The unique index on client_request_id is the real guard;
    //    this lookup is what turns a duplicate into a friendly answer.
    const existing = await findDbOrderByClientRequestId(input.clientRequestId);
    if (existing) {
      return NextResponse.json({
        success: true,
        duplicate: true,
        smsSent: existing.smsSent,
        paymentMessage: isPhonePayment(existing.paymentReference) ? 'This payment request is already saved. Check its status; no second prompt was sent.' : undefined,
        message: `Order #RD-${existing.id} was already created.`,
        order: existing
      });
    }

    const paymentEmail = input.phonePayment ? resolvePhonePaymentEmail(input.customerEmail, getAdminEmail()) : null;
    if (input.phonePayment && (!isPaystackConfigured() || !paymentEmail)) {
      return NextResponse.json({ error: 'Configure Paystack and a valid admin email before requesting Mobile Money.' }, { status: 503 });
    }

    // In-person orders have no added surcharge; the store covers gateway fees.
    const pricing = await priceOrderDraft(
      input.items.map((item) => ({
        productSlug: item.productSlug,
        color: item.color,
        size: item.size,
        quantity: item.quantity
      })),
      { applyServiceCharge: false, allowOutOfStock: input.allowOutOfStock === true }
    );

    if (!pricing.ok) {
      return NextResponse.json({ error: pricing.error }, { status: pricing.status });
    }

    const draft = pricing.draft;
    const delivery: ServerDeliveryQuote = input.deliveryMode === 'pickup'
      ? { method: 'none', fee: 0, shippingCity: input.shippingCity }
      : await quoteDeliveryForCheckout({
          ...input,
          outsideAccraStation: input.deliveryMode === 'outside-accra'
        }, await getDeliverySettings());
    if (delivery.error) {
      return NextResponse.json({ error: delivery.error, code: delivery.code }, { status: delivery.status || 400 });
    }
    if (deliveryFeeChanged(delivery, input.expectedDeliveryFee)) {
      return NextResponse.json({
        error: 'The delivery price changed. Review the updated total before creating the order.',
        code: 'delivery_price_changed',
        deliveryFee: delivery.fee
      }, { status: 409 });
    }

    // Non-product work — printing and customisation. Rounded and summed
    // server-side; the browser's arithmetic is never taken on trust.
    const extras = (input.extras || []).map((extra) => ({
      label: extra.label.trim(),
      amount: Math.round(extra.amount * 100) / 100
    }));
    const extrasTotal = sumOrderExtras(extras);

    // A discount is off the whole bill, services included — that is what "10%
    // off" means to the person being quoted it.
    const billBeforeDiscount = Math.round((draft.subtotal + extrasTotal + delivery.fee) * 100) / 100;
    const discount = resolveDiscount(billBeforeDiscount, input.discountType, input.discountValue);
    const grandTotal = Math.round((billBeforeDiscount - discount) * 100) / 100;
    if (input.phonePayment && (grandTotal <= 0 || Math.round(input.phonePayment.expectedTotal * 100) !== Math.round(grandTotal * 100))) {
      return NextResponse.json({ error: 'The order total changed. Review current prices before requesting payment.', code: 'order_price_changed' }, { status: 409 });
    }

    // 3. Reserve stock and persist the order together.
    const primary = draft.items[0];
    const paidNow = input.paidNow === true;
    const sendSmsNow = input.sendSmsNow === true && Boolean(input.customerPhone);
    const now = new Date().toISOString();

    const noteParts = [input.note?.trim(), input.allowOutOfStock ? 'Sold past the recorded stock level.' : '']
      .filter(Boolean)
      .join(' | ');

    // "Paid now" and "cash on delivery" are contradictory. Money in hand is cash,
    // so the method and the channel cannot disagree about which it was.
    const settledMethod = input.paymentMethod === 'COD' ? 'CASH' : input.paymentMethod;

    let order;
    try {
      order = await createDbOrderWithStock({
        productId: primary.productId,
        productName: primary.productName,
        productSlug: primary.productSlug,
        selectedColor: draft.summaryColor,
        selectedSize: draft.summarySize,
        items: draft.items,
        totalQuantity: draft.totalQuantity,
        subtotal: draft.subtotal,
        serviceCharge: 0,
        extras,
        discount,
        price: grandTotal,
        customerName: input.customerName || 'Walk-in customer',
        customerPhone: input.customerPhone,
        customerEmail: input.customerEmail,
        shippingAddress: input.shippingAddress,
        shippingCity: delivery.shippingCity,
        deliveryMethod: delivery.method,
        deliveryFee: delivery.fee,
        relay: delivery.relay,
        source: 'admin',
        clientRequestId: input.clientRequestId,
        stockReserved: paidNow,
        stockReleased: false,
        smsSent: false,
        smsDeferred: !sendSmsNow,

        ...(input.phonePayment ? {
          paymentMethod: 'PAYSTACK', momoNetwork: input.phonePayment.provider,
          paymentReference: `RDX-IP-${randomBytes(16).toString('hex')}`,
          status: 'Awaiting Payment', paymentStatus: 'unpaid' as const,
          gatewayResponse: 'Phone payment request saved; awaiting provider confirmation.',
          paymentNote: noteParts || 'Customer agreed to the total, phone and network for an admin-initiated Mobile Money request.'
        } : paidNow
          ? {
              paymentMethod: settledMethod,
              momoNetwork: settledMethod === 'MOMO' ? input.momoNetwork : undefined,
              status: input.fulfilmentStatus || 'Pending',
              paymentStatus: 'paid' as const,
              paidAt: now,
              amountPaid: grandTotal,
              paymentChannel: PAYMENT_CHANNELS[settledMethod] || 'manual',
              paymentVerifiedBy: 'admin' as const,
              lastVerifiedAt: now,
              paymentNote: noteParts || 'Recorded in person by an admin.'
            }
          : {
              // Nothing has been collected yet, so the order is cash on delivery
              // whatever the merchant intends to be paid with later.
              paymentMethod: 'COD',
              status: input.fulfilmentStatus || 'Pending',
              paymentStatus: 'unpaid' as const,
              paymentNote: noteParts || 'Created in person by an admin — payment on delivery.'
            })
      }, draft.lines, input.allowOutOfStock === true);
    } catch (error: any) {
      // Two identical submissions can pass the lookup above at the same instant.
      // The unique index catches the loser, and that is a duplicate — not a
      // failure. Return the order the winner created.
      if (isUniqueViolation(error)) {
        const winner = await findDbOrderByClientRequestId(input.clientRequestId);
        if (winner) {
          return NextResponse.json({
            success: true,
            duplicate: true,
            smsSent: winner.smsSent,
            paymentMessage: isPhonePayment(winner.paymentReference) ? 'This payment request is already saved. Check its status; no second prompt was sent.' : undefined,
            message: `Order #RD-${winner.id} was already created.`,
            order: winner
          });
        }
      }

      if (error?.code === 'P0001') {
        return NextResponse.json({ error: error.message || 'Requested stock is unavailable.' }, { status: 400 });
      }

      console.error('Could not record the admin-created order:', error);
      return NextResponse.json(
        { error: 'We could not save that order. Nothing was changed — please try again.' },
        { status: 500 }
      );
    }

    if (input.phonePayment) {
      // Only the creator of this unique row can send the charge. Retries above
      // return the saved order, including when the original response was lost.
      const payment = await sendClaimedPhonePayment(order, input.phonePayment.provider, paymentEmail!);
      return NextResponse.json({
        success: true, duplicate: false, order: payment.order,
        smsSent: payment.order.smsSent, paymentMessage: payment.message,
        paymentRequestAccepted: payment.requestAccepted,
        message: `Order #RD-${order.id} saved.`,
        smsReason: 'Confirmation SMS is sent only after verified payment, if selected.'
      });
    }

    // The sale is committed. Nothing past this point may hand the stock back.
    queueRelayDispatch(order);

    // 5. CONFIRMATION SMS — awaited, because a detached promise is not
    //    guaranteed to finish once a serverless function has already returned.
    //    A failure here is reported, never fatal: the order exists either way,
    //    and the panel offers a Resend button.
    const smsSent = sendSmsNow ? await notifyOrderOnce(order) : false;
    const msisdn = formatGhanaPhone(order.customerPhone);

    console.log(
      `[admin-order] Order #RD-${order.id} created in the panel — GH₵${grandTotal.toFixed(2)}` +
        `${extrasTotal > 0 ? ` (incl. GH₵${extrasTotal.toFixed(2)} services)` : ''}` +
        `${discount > 0 ? ` (GH₵${discount.toFixed(2)} off)` : ''}, ` +
        `${paidNow ? 'paid' : 'unpaid'}, SMS ${!sendSmsNow ? 'deferred' : smsSent ? 'sent' : 'not sent'}.`
    );

    return NextResponse.json({
      success: true,
      duplicate: false,
      smsSent,
      smsReason: !sendSmsNow
        ? 'SMS is saved for later. Add a phone number in Orders when ready to send it.'
        : smsSent
        ? undefined
        : isValidGhanaPhone(msisdn)
        ? 'The SMS gateway did not accept the message. You can resend it from the orders table.'
        : `"${order.customerPhone}" is not a valid Ghanaian number, so no text was sent.`,
      message: `Order #RD-${order.id} created.`,
      order: { ...order, smsSent, smsDeferred: !sendSmsNow }
    });
  } catch (error: any) {
    console.error('API admin order create error:', error);
    return NextResponse.json(
      { error: error?.message || 'Failed to create that order.' },
      { status: 500 }
    );
  }
}
