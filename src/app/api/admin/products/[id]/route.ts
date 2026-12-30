import { revalidatePath } from 'next/cache';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireStaff } from '@/lib/admin-auth';
import { askAgain, decideProduct, getAdminProduct, removeProduct, saveProduct, saveStock, setProductVisible, type SaveResult } from '@/lib/admin-products-db';
import { alertTeam } from '@/lib/alerts';
import { productFields, productProblem } from '@/lib/product-form';
import { can, type Staff } from '@/lib/staff-permissions';
import type { Variant } from '@/types/product';

export const dynamic = 'force-dynamic';

const no = (error: string, status: number) => NextResponse.json({ error }, { status });
const refresh = (slug?: string) => { for (const path of ['/', '/shop', '/search', ...(slug ? [`/products/${slug}`] : [])]) revalidatePath(path); };
const answer = (result: SaveResult, message: string) => {
  if (!result.ok) return no(result.error, result.status);
  refresh(result.product.product.slug);
  return NextResponse.json({ success: true, message, product: result.product.product });
};

/** People who only add products can still fix their own while it waits. */
const mayEdit = (staff: Staff, item: { approval: string; createdById: string | null }) =>
  can(staff, 'products_edit') || (can(staff, 'products_add') && item.approval !== 'ok' && item.createdById === staff.id);

const opened = z.array(z.object({ color: z.string(), size: z.string(), inventory: z.number().nullable().optional(), stockStatus: z.enum(['in_stock', 'out_of_stock']).optional() })).max(2500);

const counts = z.array(z.object({ color: z.string().max(60), size: z.string().max(30), stock: z.number().int().min(0).max(999_999).nullable() })).min(1).max(2500);

export async function PATCH(request: Request, { params }: RouteContext<'/api/admin/products/[id]'>) {
  const auth = await requireStaff(['products_edit', 'products_add']);
  if ('response' in auth) return auth.response;
  const { id } = await params;
  try {
    const item = await getAdminProduct(id);
    if (!item) return no('That product is not here any more.', 404);
    if (!mayEdit(auth.staff, item)) return no('You can only change your own products while they wait for approval.', 403);
    const body = await request.json().catch(() => null);
    const fields = productFields.safeParse(body?.fields);
    const stock = opened.safeParse(body?.opened);
    if (!fields.success) return no(fields.error.issues[0]?.message ?? 'Check the form.', 400);
    if (!stock.success) return no('Open the product again, then make your change.', 400);
    const problem = productProblem(fields.data);
    if (problem) return no(problem, 400);
    const result = await saveProduct(auth.staff, id, fields.data, stock.data as Variant[]);
    if (result.ok && item.approval === 'declined') {
      await askAgain(id);
      if (!can(auth.staff, 'products_publish')) alertTeam('approve', { title: 'A product was fixed', body: `${result.product.product.name} waits for your OK again.`, url: `/admin/products/${id}` });
    }
    return answer(result, 'Saved');
  } catch (error) {
    console.error('[products] Saving failed:', error);
    return no('Could not save. Try again.', 500);
  }
}

export async function POST(request: Request, { params }: RouteContext<'/api/admin/products/[id]'>) {
  const { id } = await params;
  const body = await request.json().catch(() => null);
  const action = String(body?.action ?? '');
  const deciding = action === 'approve' || action === 'decline';
  const auth = await requireStaff(deciding ? 'products_publish' : 'products_edit');
  if ('response' in auth) return auth.response;
  try {
    if (deciding) return answer(await decideProduct(auth.staff, id, action === 'approve', String(body?.reason ?? '').trim().slice(0, 300)), action === 'approve' ? 'It is in the shop now' : 'Sent back');
    if (action === 'stock') {
      const sizes = counts.safeParse(body?.sizes);
      return sizes.success ? answer(await saveStock(auth.staff, id, sizes.data), 'Stock saved') : no('Check the numbers.', 400);
    }
    if (action === 'show' || action === 'hide') return answer(await setProductVisible(auth.staff, id, action === 'show'), action === 'show' ? 'It is in the shop' : 'Hidden from the shop');
    return no('Unknown action.', 400);
  } catch (error) {
    console.error(`[products] "${action}" failed:`, error);
    return no('That did not work. Try again.', 500);
  }
}

export async function DELETE(_request: Request, { params }: RouteContext<'/api/admin/products/[id]'>) {
  const auth = await requireStaff(['products_remove', 'products_add']);
  if ('response' in auth) return auth.response;
  const { id } = await params;
  try {
    const item = await getAdminProduct(id);
    if (!item) return no('That product is not here any more.', 404);
    const own = item.approval !== 'ok' && item.createdById === auth.staff.id;
    if (!can(auth.staff, 'products_remove') && !own) return no('You don’t have access to remove products. Ask the main admin.', 403);
    const removed = await removeProduct(auth.staff, id);
    if (!removed) return no('That product is not here any more.', 404);
    refresh(item.product.slug);
    return NextResponse.json({ success: true, message: `${removed.name} was removed`, activityId: removed.activityId });
  } catch (error) {
    console.error('[products] Removing failed:', error);
    return no('Could not remove it. Try again.', 500);
  }
}
