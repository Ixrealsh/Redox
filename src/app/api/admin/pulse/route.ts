import { after, NextResponse } from 'next/server';
import { requireStaff } from '@/lib/admin-auth';
import { getHome } from '@/lib/admin-home';
import { paidSince } from '@/lib/admin-orders-db';
import { refreshStaleRelayDeliveries } from '@/lib/relay-dispatch';
import { can } from '@/lib/staff-permissions';

export const dynamic = 'force-dynamic';

/**
 * The open admin's heartbeat: a few numbers instead of every order. When
 * `stamp` is not what it was, something changed and the screen asks for itself again.
 */
export async function GET(request: Request) {
  const auth = await requireStaff();
  if ('response' in auth) return auth.response;
  const since = new URL(request.url).searchParams.get('since') || '';
  try {
    const seesOrders = can(auth.staff, 'orders_view');
    const [home, paid] = await Promise.all([
      getHome(auth.staff),
      seesOrders && Number.isFinite(Date.parse(since)) ? paidSince(new Date(since).toISOString()) : []
    ]);
    if (seesOrders) after(() => refreshStaleRelayDeliveries({ limit: 10, staleMs: 2 * 60_000 }).then(() => undefined, () => undefined));
    const counts = Object.fromEntries(home.todo.map((entry) => [entry.key, entry.count]));
    const { orders } = home;
    return NextResponse.json(
      { counts, paid, now: new Date().toISOString(), stamp: JSON.stringify([counts, orders && [orders.toPack, orders.packing, orders.sent, orders.ordersToday, orders.lastPaidAt], home.products]) },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error) {
    console.error('[admin] Pulse failed:', error);
    return NextResponse.json({ error: 'Could not check right now.' }, { status: 503 });
  }
}
