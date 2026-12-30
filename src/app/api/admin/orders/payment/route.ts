import { randomBytes } from 'node:crypto';
import { NextResponse } from 'next/server';
import { recordActivity } from '@/lib/activity-db';
import { getAdminEmail, requireStaff } from '@/lib/admin-auth';
import { claimDbPhonePayment, getDbOrderById } from '@/lib/catalog-db';
import { isDbConfigured } from '@/lib/db';
import { phonePaymentSchema, isSameOriginJson, resolvePhonePaymentEmail } from '@/lib/in-person-payment';
import { formatGhanaPhone } from '@/lib/phone';
import { isPaystackConfigured } from '@/lib/paystack-server';
import { sendClaimedPhonePayment } from '@/lib/phone-payment-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const auth = await requireStaff('orders_sell');
  if ('response' in auth) return auth.response;
  if (!isSameOriginJson(request)) {
    return NextResponse.json({ error: 'A same-origin JSON request is required.' }, { status: 403 });
  }
  const parsed = phonePaymentSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Confirm the customer phone, network and consent.' }, { status: 400 });
  if (!isDbConfigured || !isPaystackConfigured()) {
    return NextResponse.json({ error: 'Database and Paystack must be configured before requesting payment.' }, { status: 503 });
  }
  try {
    const input = parsed.data;
    const existing = await getDbOrderById(input.orderId);
    if (!existing) return NextResponse.json({ error: 'Order not found.' }, { status: 404 });
    if (formatGhanaPhone(existing.customerPhone) !== input.expectedPhone) {
      return NextResponse.json({ error: 'The phone number changed. Refresh and review the order.' }, { status: 409 });
    }
    const email = resolvePhonePaymentEmail(existing.customerEmail, getAdminEmail());
    if (!email) return NextResponse.json({ error: 'Configure a valid admin email or supply a customer email.' }, { status: 503 });
    const order = await claimDbPhonePayment({
      ...input, customerPhone: existing.customerPhone,
      reference: `RDX-IP-${input.orderId}-${randomBytes(16).toString('hex')}`
    });
    if (!order) {
      return NextResponse.json({ error: 'Payment already requested or order changed. Refresh and use Check Paystack; do not collect payment twice.' }, { status: 409 });
    }
    const result = await sendClaimedPhonePayment(order, input.provider, email);
    await recordActivity(auth.staff, { action: 'order_momo', kind: 'order', targetId: order.id, targetName: `${order.orderNumber ?? 'Waiting for MoMo'} · ${order.customerName}`, after: { amount: order.price } });
    return NextResponse.json({
      success: result.requestAccepted, message: result.message, order: result.order,
      ...(!result.requestAccepted ? { error: result.message } : {})
    }, { status: result.requestAccepted ? 200 : 502 });
  } catch (error) {
    console.error('[phone-payment] Request failed:', error);
    return NextResponse.json({ error: 'Could not confirm the request. Refresh and check Paystack before taking another payment.' }, { status: 500 });
  }
}
