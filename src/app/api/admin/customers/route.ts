import { NextResponse } from 'next/server';
import { requireStaff } from '@/lib/admin-auth';
import { findCustomer } from '@/lib/admin-orders-db';

export const dynamic = 'force-dynamic';

/** Who this phone number belongs to, for whoever is writing down a sale. POST, so the number is never in an address or a log. */
export async function POST(request: Request) {
  const auth = await requireStaff('orders_sell');
  if ('response' in auth) return auth.response;
  const phone = String((await request.json().catch(() => null))?.phone ?? '').slice(0, 30);
  try {
    return NextResponse.json({ customer: await findCustomer(phone) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('[admin] Looking up a customer failed:', error);
    return NextResponse.json({ error: 'Could not look that up.' }, { status: 503 });
  }
}
