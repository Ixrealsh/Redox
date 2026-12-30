import { revalidatePath } from 'next/cache';
import { NextResponse } from 'next/server';
import { requireStaff } from '@/lib/admin-auth';
import { createProduct } from '@/lib/admin-products-db';
import { alertTeam } from '@/lib/alerts';
import { productFields, productProblem } from '@/lib/product-form';
import { can } from '@/lib/staff-permissions';

export const dynamic = 'force-dynamic';

/** Adds a product. It goes straight in the shop only for people who approve products themselves. */
export async function POST(request: Request) {
  const auth = await requireStaff('products_add');
  if ('response' in auth) return auth.response;
  const parsed = productFields.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Check the form.' }, { status: 400 });
  const problem = productProblem(parsed.data);
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });
  try {
    const publish = can(auth.staff, 'products_publish');
    const saved = await createProduct(auth.staff, parsed.data, { publish });
    if (publish) for (const path of ['/', '/shop']) revalidatePath(path);
    else alertTeam('approve', { title: 'A product waits for your OK', body: `${saved.product.name}, added by ${auth.staff.name}`, url: `/admin/products/${saved.product.id}` });
    return NextResponse.json({ success: true, id: saved.product.id, waiting: !publish });
  } catch (error) {
    console.error('[products] Adding failed:', error);
    return NextResponse.json({ error: 'Could not save the product. Try again.' }, { status: 500 });
  }
}
