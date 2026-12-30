import { revalidatePath } from 'next/cache';
import { NextResponse } from 'next/server';
import { UNDO_DAYS } from '@/lib/activity';
import { getActivity, UNDOABLE } from '@/lib/activity-db';
import { requireStaff } from '@/lib/admin-auth';
import { restoreOrder } from '@/lib/admin-orders-db';
import { undoProduct } from '@/lib/admin-products-db';
import type { Permission } from '@/lib/staff-permissions';
import { can } from '@/lib/staff-permissions';

export const dynamic = 'force-dynamic';

const no = (error: string, status: number) => NextResponse.json({ error }, { status });

/** Undo. It takes the same switch as doing the thing in the first place. */
export async function POST(_request: Request, { params }: RouteContext<'/api/admin/activity/[id]'>) {
  const auth = await requireStaff(['products_edit', 'products_remove', 'orders_remove']);
  if ('response' in auth) return auth.response;
  const { id } = await params;
  try {
    const entry = await getActivity(id);
    if (!entry || !UNDOABLE.has(entry.action)) return no('That can’t be undone.', 404);
    const needs: Permission = entry.action === 'order_removed' ? 'orders_remove' : entry.action === 'product_removed' ? 'products_remove' : 'products_edit';
    if (!can(auth.staff, needs)) return no('You don’t have access to undo this. Ask the main admin.', 403);
    if (Date.now() - Date.parse(entry.at) > UNDO_DAYS * 86_400_000) return no(`Only the last ${UNDO_DAYS} days can be undone.`, 409);
    const result = entry.kind === 'order' ? await restoreOrder(auth.staff, entry) : await undoProduct(auth.staff, entry);
    if (!result.ok) return no(result.error, 409);
    if (entry.kind === 'product') for (const path of ['/', '/shop', '/search']) revalidatePath(path);
    return NextResponse.json({ success: true, message: 'Done. It is back to how it was.' });
  } catch (error) {
    console.error('[activity] Undo failed:', error);
    return no('Could not undo that. Try again.', 500);
  }
}
