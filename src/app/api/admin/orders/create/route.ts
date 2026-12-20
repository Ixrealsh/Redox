import { requireAdminSession } from '@/lib/admin-auth';
import { isSameOriginJson } from '@/lib/in-person-payment';
import { createAdminOrder } from '@/lib/create-admin-order';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: Request) {
  const authError = await requireAdminSession();
  if (authError) return authError;
  if (!isSameOriginJson(request)) return Response.json({ error: 'A same-origin JSON request is required.' }, { status: 403 });
  return createAdminOrder(request);
}
