import { NextResponse } from 'next/server';
import { onlyChanged } from '@/lib/activity';
import { recordActivity } from '@/lib/activity-db';
import { saveShopSettings } from '@/lib/admin-settings-db';
import { requireStaff } from '@/lib/admin-auth';

export const dynamic = 'force-dynamic';

/** Main admin only: which texts and alerts go out. */
export async function PATCH(request: Request) {
  const auth = await requireStaff('owner');
  if ('response' in auth) return auth.response;
  try {
    const { before, after } = await saveShopSettings(await request.json().catch(() => null));
    const changed = onlyChanged({ ...before }, { ...after });
    if (Object.keys(changed.after).length) await recordActivity(auth.staff, { action: 'settings_changed', kind: 'setup', ...changed });
    return NextResponse.json({ success: true, settings: after });
  } catch (error) {
    console.error('[settings] Saving failed:', error);
    return NextResponse.json({ error: 'Could not save. Try again.' }, { status: 503 });
  }
}
