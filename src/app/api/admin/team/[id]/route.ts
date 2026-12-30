import { NextResponse } from 'next/server';
import { recordActivity } from '@/lib/activity-db';
import { requireStaff } from '@/lib/admin-auth';
import { resolveSiteUrl } from '@/lib/site-url';
import { createInvite, endAllSessions, getMember, removeMember, setMemberPermissions } from '@/lib/staff-db';
import { cleanPermissions, jobLabel, PERMISSIONS } from '@/lib/staff-permissions';
import { INVITE_HOURS } from '@/lib/staff-rules';

export const dynamic = 'force-dynamic';

const no = (error: string, status: number) => NextResponse.json({ error }, { status });
const GONE = 'That person is not on the team any more.';
const names = (permissions: string[]) => PERMISSIONS.filter((entry) => permissions.includes(entry.key)).map((entry) => entry.label);

/** Changes what someone may do. It counts from their very next tap. */
export async function PATCH(request: Request, { params }: RouteContext<'/api/admin/team/[id]'>) {
  const auth = await requireStaff('owner');
  if ('response' in auth) return auth.response;
  const { id } = await params;
  const before = await getMember(id);
  if (!before) return no(GONE, 404);
  if (before.isOwner) return no('The main admin can always do everything.', 409);
  const permissions = cleanPermissions((await request.json().catch(() => null))?.permissions);
  if (!permissions.length) return no('Leave at least one thing on, or take them off the team.', 400);

  const staff = await setMemberPermissions(id, permissions);
  if (!staff) return no(GONE, 404);
  const added = names(permissions.filter((key) => !before.permissions.includes(key)));
  const taken = names(before.permissions.filter((key) => !permissions.includes(key)));
  if (added.length || taken.length) {
    await recordActivity(auth.staff, {
      action: 'team_changed', kind: 'team', targetId: id, targetName: staff.name,
      before: { job: jobLabel(before.permissions), can: names(before.permissions) }, after: { job: jobLabel(permissions), can: names(permissions) }
    });
  }
  return NextResponse.json({ success: true, staff });
}

/** `new-password`: a link to choose a new one. `sign-out`: off every device, still on the team. */
export async function POST(request: Request, { params }: RouteContext<'/api/admin/team/[id]'>) {
  const auth = await requireStaff('owner');
  if ('response' in auth) return auth.response;
  const { id } = await params;
  const member = await getMember(id);
  if (!member) return no(GONE, 404);
  if (member.isOwner) return no('This works for the people you added, not for yourself.', 409);
  const action = (await request.json().catch(() => null))?.action;

  if (action === 'sign-out') {
    await endAllSessions(id);
    await recordActivity(auth.staff, { action: 'team_signed_out', kind: 'team', targetId: id, targetName: member.name });
    return NextResponse.json({ success: true });
  }
  if (action === 'new-password') {
    const { secret } = await createInvite({ kind: 'reset', email: member.email, permissions: [], memberId: id, createdBy: auth.staff.id });
    await recordActivity(auth.staff, { action: 'team_password_link', kind: 'team', targetId: id, targetName: member.name });
    return NextResponse.json({ success: true, link: `${resolveSiteUrl(request)}/admin/join#${secret}`, hours: INVITE_HOURS }, { headers: { 'Cache-Control': 'no-store' } });
  }
  return no('Unknown request.', 400);
}

export async function DELETE(_request: Request, { params }: RouteContext<'/api/admin/team/[id]'>) {
  const auth = await requireStaff('owner');
  if ('response' in auth) return auth.response;
  const { id } = await params;
  const removed = await removeMember(id);
  if (!removed) return no(GONE, 404);
  await recordActivity(auth.staff, { action: 'team_removed', kind: 'team', targetId: id, targetName: removed.name });
  return NextResponse.json({ success: true });
}
