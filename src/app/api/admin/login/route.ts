import { NextResponse } from 'next/server';
import { getAdminEmail, signInOn } from '@/lib/admin-auth';
import { recordActivity } from '@/lib/activity-db';
import { alertTeam } from '@/lib/alerts';
import { isDbConfigured } from '@/lib/db';
import { getFirebaseWebApiKey } from '@/lib/firebase-config';
import { requestKey } from '@/lib/rate-limit';
import { allowTry, ensureOwner, findMemberForSignIn, forgetTries } from '@/lib/staff-db';
import { checkPassword, pretendToCheck } from '@/lib/staff-password';
import type { Staff } from '@/lib/staff-permissions';
import { cleanEmail } from '@/lib/staff-rules';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const no = (error: string, status: number) => NextResponse.json({ error }, { status });
/** One sentence for every kind of wrong, so it never says which part was right. */
const WRONG = 'Wrong email or password.';
const WAIT = 'Too many tries. Wait 15 minutes, then try again.';

/** The main admin's password lives with Firebase, as it always has. */
async function ownerPasswordIsRight(email: string, password: string): Promise<boolean> {
  const response = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(getFirebaseWebApiKey())}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, returnSecureToken: true })
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status >= 500) throw new Error(`Firebase answered ${response.status}`);
    return false;
  }
  // The account Firebase opened must be the main admin's own.
  return cleanEmail(data?.email) === cleanEmail(email);
}

export async function POST(request: Request) {
  if (!isDbConfigured) return no('The database is not connected, so nobody can sign in. Set DATABASE_URL and deploy again.', 503);
  try {
    const body = await request.json().catch(() => null);
    const email = cleanEmail(body?.email);
    const password = typeof body?.password === 'string' ? body.password : '';
    if (!email || !password) return no('Type your email and password.', 400);
    if (email.length > 254 || password.length > 200) return no(WRONG, 401);

    // Per person on one connection, per connection, and per account from anywhere. The main admin's
    // account has Firebase's own limit instead, so a stranger can't lock the owner out by guessing.
    const isOwner = email === cleanEmail(getAdminEmail());
    const from = requestKey(request);
    const pair = `sign-in:${email}:${from}`;
    if (!(await allowTry(pair, 6, 15)) || !(await allowTry(`sign-in-from:${from}`, 40, 15))) return no(WAIT, 429);
    if (!isOwner && !(await allowTry(`sign-in-to:${email}`, 60, 60))) return no(WAIT, 429);

    let staff: Staff | null = null;
    if (isOwner) {
      if (await ownerPasswordIsRight(getAdminEmail(), password)) staff = await ensureOwner(email);
    } else {
      const member = await findMemberForSignIn(email);
      const right = member ? await checkPassword(password, member.passwordHash) : await pretendToCheck(password);
      if (member && right) staff = member.staff;
    }
    if (!staff) return no(WRONG, 401);

    const response = NextResponse.json({ success: true });
    const { newDevice } = await signInOn(response, request, staff);
    await forgetTries(pair);
    await recordActivity(staff, { action: 'signed_in', kind: 'team', targetId: staff.id, targetName: staff.name });
    if (newDevice && !staff.isOwner) alertTeam('team', { title: `${staff.name} signed in`, body: 'On a phone or computer they have not used before.', url: '/admin/team' });
    return response;
  } catch (error) {
    console.error('[admin] Sign-in failed:', error);
    return no('Could not sign you in right now. Try again in a minute.', 503);
  }
}
