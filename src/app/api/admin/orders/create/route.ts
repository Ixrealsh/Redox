import { recordActivity } from '@/lib/activity-db';
import { requireStaff } from '@/lib/admin-auth';
import { createAdminOrder } from '@/lib/create-admin-order';
import { isSameOriginJson } from '@/lib/in-person-payment';
import { paidWith } from '@/lib/order-steps';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: Request) {
  const auth = await requireStaff('orders_sell');
  if ('response' in auth) return auth.response;
  if (!isSameOriginJson(request)) return Response.json({ error: 'A same-origin JSON request is required.' }, { status: 403 });
  const response = await createAdminOrder(request, auth.staff);
  const { order, success, duplicate } = await response.clone().json().catch(() => ({}));
  if (success && order && !duplicate) {
    await recordActivity(auth.staff, {
      action: 'order_created', kind: 'order', targetId: order.id, targetName: `${order.orderNumber ?? 'Waiting for MoMo'} · ${order.customerName}`,
      after: { total: order.price, method: order.paymentStatus === 'paid' ? paidWith(order) : 'Not paid yet' }
    });
  }
  return response;
}
