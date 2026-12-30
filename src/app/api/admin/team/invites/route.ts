import { NextResponse } from 'next/server';
import { recordActivity } from '@/lib/activity-db';
import { getAdminEmail, requireStaff } from '@/lib/admin-auth';
import { resolveSiteUrl } from '@/lib/site-url';
import { cancelInvite, createInvite, isOnTeam } from '@/lib/staff-db';
import { cleanPermissions, jobLabel } from '@/lib/staff-permissions';
import { cleanEmail, INVITE_HOURS, isEmail } from '@/lib/staff-rules';

export const dynamic = 'force-dynamic';

const no = (error: string, status: number) => NextResponse.json({ error }, { status });

/** Main admin only: an email in, a private link out. The link is shown this once and never stored. */
export async function POST(request: Request) {
  const auth = await requireStaff('owner');
  if ('response' in auth) return auth.response;
  const body = await request.json().catch(() => null);
  const email = cleanEmail(body?.email);
  const permissions = cleanPermissions(body?.permissions);
  if (!isEmail(email)) return no('Type their full email, like ama@gmail.com.', 400);
  if (email === cleanEmail(getAdminEmail())) return no('That is your own email.', 400);
  if (!permissions.length) return no('Choose at least one thing they can do.', 400);
  if (await isOnTeam(email)) return no('That person is already on the team.', 409);

  const { invite, secret } = await createInvite({ kind: 'join', email, permissions, createdBy: auth.staff.id });
  await recordActivity(auth.staff, { action: 'team_invited', kind: 'team', targetId: invite.id, targetName: email, after: { job: jobLabel(permissions) } });
  return NextResponse.json(
    { success: true, invite, link: `${resolveSiteUrl(request)}/admin/join#${secret}`, hours: INVITE_HOURS },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}

export async function DELETE(request: Request) {
  const auth = await requireStaff('owner');
  if ('response' in auth) return auth.response;
  const invite = await cancelInvite(String(new URL(request.url).searchParams.get('id') || ''));
  if (!invite) return no('That invite was already used or cancelled.', 409);
  await recordActivity(auth.staff, { action: 'team_invite_cancelled', kind: 'team', targetId: invite.id, targetName: invite.email });
  return NextResponse.json({ success: true });
}
