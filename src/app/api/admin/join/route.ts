import { NextResponse } from 'next/server';
import { alertTeam } from '@/lib/alerts';
import { recordActivity } from '@/lib/activity-db';
import { getAdminEmail } from '@/lib/admin-auth';
import { isDbConfigured } from '@/lib/db';
import { requestKey } from '@/lib/rate-limit';
import { acceptInvite, acceptReset, allowTry, countWrongEmail, findInvite } from '@/lib/staff-db';
import { hashPassword, looksLikeSecret } from '@/lib/staff-password';
import { jobLabel } from '@/lib/staff-permissions';
import { cleanEmail, cleanName, maskEmail, passwordProblem, phoneProblem } from '@/lib/staff-rules';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const no = (error: string, status: number, extra: Record<string, unknown> = {}) => NextResponse.json({ error, ...extra }, { status, headers: { 'Cache-Control': 'no-store' } });
const DEAD = 'This link no longer works. Ask the main admin for a new one.';

/**
 * The page behind an invite link. The link's secret comes after the "#", which
 * browsers never send, so it only ever arrives here, in the body of a POST.
 *
 * `check`  → what the link is for, with the email mostly hidden.
 * `accept` → the person types the invited email themselves; a link that was
 *            passed on by mistake is no use without knowing whose it is.
 */
export async function POST(request: Request) {
  if (!isDbConfigured) return no('The admin is not ready yet. Try again later.', 503);
  try {
    const from = requestKey(request);
    if (!(await allowTry(`join:${from}`, 40, 15))) return no('Too many tries. Wait 15 minutes, then open the link again.', 429);

    const body = await request.json().catch(() => null);
    if (!looksLikeSecret(body?.secret)) return no(DEAD, 410);
    const invite = await findInvite(body.secret);
    if (!invite || invite.email === cleanEmail(getAdminEmail())) return no(DEAD, 410);

    if (body.action === 'check') {
      return NextResponse.json(
        { kind: invite.kind, emailHint: maskEmail(invite.email), job: jobLabel(invite.permissions), expiresAt: invite.expiresAt },
        { headers: { 'Cache-Control': 'no-store' } }
      );
    }
    if (body.action !== 'accept') return no('Unknown request.', 400);

    const email = cleanEmail(body.email);
    if (email !== invite.email) {
      const left = await countWrongEmail(body.secret);
      return left > 0
        ? no('That is not the email this link was made for. Use the one the main admin invited.', 403, { field: 'email' })
        : no(DEAD, 410);
    }

    const password = typeof body.password === 'string' ? body.password : '';
    const name = invite.kind === 'join' ? cleanName(body.name) : (invite.memberName ?? '');
    if (invite.kind === 'join') {
      if (name.length < 2) return no('Type your name.', 400, { field: 'name' });
      const phone = phoneProblem(String(body.phone ?? ''));
      if (phone) return no(phone, 400, { field: 'phone' });
    }
    const weak = passwordProblem(password, { email, name });
    if (weak) return no(weak, 400, { field: 'password' });

    const passwordHash = await hashPassword(password);
    const staff = invite.kind === 'join'
      ? await acceptInvite({ secret: body.secret, email, name, phone: String(body.phone).trim().slice(0, 20), passwordHash })
      : await acceptReset({ secret: body.secret, email, passwordHash });
    if (!staff) return no(DEAD, 410);

    await recordActivity(staff, { action: invite.kind === 'join' ? 'team_joined' : 'team_new_password', kind: 'team', targetId: staff.id, targetName: staff.name });
    if (invite.kind === 'join') alertTeam('team', { title: `${staff.name} joined the team`, body: `${jobLabel(staff.permissions)} · ${staff.phone}`, url: '/admin/team' });
    return NextResponse.json({ success: true, name: staff.name });
  } catch (error) {
    console.error('[admin] Joining failed:', error);
    return no('Could not save that right now. Try again in a minute.', 503);
  }
}
