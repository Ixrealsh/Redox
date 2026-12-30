import { NextResponse } from 'next/server';
import { recordActivity } from '@/lib/activity-db';
import { requireStaff } from '@/lib/admin-auth';
import { allowTry, endAllSessions, getPasswordHash, markTour, setPassword, updateOwnDetails } from '@/lib/staff-db';
import { checkPassword, hashPassword } from '@/lib/staff-password';
import { cleanName, passwordProblem, phoneProblem } from '@/lib/staff-rules';
import { isTourKey, NO_TOURS } from '@/lib/tours';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const no = (error: string, status: number) => NextResponse.json({ error }, { status });

/** Your own name and phone, password, devices and tours. Nobody can change their own access here. */
export async function PATCH(request: Request) {
  const auth = await requireStaff();
  if ('response' in auth) return auth.response;
  const { staff, sessionId } = auth;
  const body = await request.json().catch(() => null);

  if (body?.action === 'details') {
    const name = cleanName(body.name);
    const phone = String(body.phone ?? '').trim().slice(0, 20);
    if (name.length < 2) return no('Type your name.', 400);
    if (phone || !staff.isOwner) {
      const problem = phoneProblem(phone);
      if (problem) return no(problem, 400);
    }
    const saved = await updateOwnDetails(staff.id, { name, phone });
    return saved ? NextResponse.json({ success: true, staff: saved }) : no('Could not save that.', 409);
  }

  if (body?.action === 'password') {
    if (staff.isOwner) return no('Your password is kept by Firebase. Change it there.', 409);
    if (!(await allowTry(`password:${staff.id}`, 6, 15))) return no('Too many tries. Wait 15 minutes, then try again.', 429);
    const current = await getPasswordHash(staff.id);
    if (!current || !(await checkPassword(String(body.current ?? ''), current))) return no('Your current password is not right.', 403);
    const next = String(body.next ?? '');
    const problem = passwordProblem(next, staff);
    if (problem) return no(problem, 400);
    await setPassword(staff.id, await hashPassword(next), sessionId);
    await recordActivity(staff, { action: 'team_new_password', kind: 'team', targetId: staff.id, targetName: staff.name });
    return NextResponse.json({ success: true });
  }

  if (body?.action === 'tour') {
    if (body.tour !== NO_TOURS && !isTourKey(body.tour)) return no('Unknown tour.', 400);
    await markTour(staff.id, body.tour);
    return NextResponse.json({ success: true });
  }

  if (body?.action === 'sign-out-others') {
    return NextResponse.json({ success: true, count: await endAllSessions(staff.id, sessionId) });
  }
  return no('Unknown request.', 400);
}
