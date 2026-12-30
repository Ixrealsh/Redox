import { cache } from 'react';
import { cookies, headers } from 'next/headers';
import { NextResponse } from 'next/server';
import { isDbConfigured } from '@/lib/db';
import { endSession, findSession, SESSION_DAYS, startSession } from '@/lib/staff-db';
import { looksLikeSecret, newSecret } from '@/lib/staff-password';
import { can, canAny, type Permission, type Staff } from '@/lib/staff-permissions';

/**
 * The one door to the admin.
 *
 * Every admin route starts with `requireStaff` and every admin page with
 * `staffPage` (admin-page.ts). Both look the person up in the database again on
 * each request, so taking someone off the team, or one of their switches away,
 * works from that moment, on every device they have.
 */

export const SESSION_COOKIE = 'admin_session';
const DEVICE_COOKIE = 'redox_admin_device';

/** The store owner's admin account, used when ADMIN_EMAIL is not set on the host. */
const OWNER_ADMIN_EMAIL = 'redoxdesignx@gmail.com';

/** The main admin's email: ADMIN_EMAIL if set, otherwise the owner's account. Their password is checked by Firebase. */
export function getAdminEmail() {
  return (process.env.ADMIN_EMAIL || '').trim() || OWNER_ADMIN_EMAIL;
}

/** Who is signed in, or null. Costs nothing for a customer: no admin cookie, no database question. */
export const currentSession = cache(async (): Promise<{ staff: Staff; sessionId: string } | null> => {
  const secret = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!isDbConfigured || !looksLikeSecret(secret)) return null;
  return findSession(secret, getAdminEmail());
});

export const currentStaff = async (): Promise<Staff | null> => (await currentSession())?.staff ?? null;

/** 'owner': the main admin only. A list: any one of these will do. Nothing: anyone on the team. */
export type Needs = Permission | Permission[] | 'owner' | undefined;

export function mayPass(staff: Staff, needs: Needs): boolean {
  if (!needs) return true;
  if (needs === 'owner') return staff.isOwner;
  return Array.isArray(needs) ? canAny(staff, needs) : can(staff, needs);
}

const refuse = (error: string, code: string, status: number) => NextResponse.json({ error, code }, { status, headers: { 'Cache-Control': 'no-store' } });

/** A browser says which site a request comes from. Anything but this one is refused, so no other page can press buttons for you. */
async function fromThisSite(): Promise<boolean> {
  const sent = await headers();
  const origin = sent.get('origin');
  if (!origin) return true;
  try {
    return new URL(origin).host === (sent.get('x-forwarded-host') || sent.get('host'));
  } catch {
    return false;
  }
}

export async function requireStaff(needs?: Needs): Promise<{ staff: Staff; sessionId: string } | { response: NextResponse }> {
  if (!(await fromThisSite())) return { response: refuse('This request did not come from the admin.', 'wrong_site', 403) };
  const session = await currentSession();
  if (!session) return { response: refuse('You are signed out. Sign in again.', 'signed_out', 401) };
  if (!mayPass(session.staff, needs)) {
    return { response: refuse(needs === 'owner' ? 'Only the main admin can do this.' : 'You don’t have access to this. Ask the main admin.', 'no_access', 403) };
  }
  return session;
}

/** "Chrome on Android", for the list of devices someone is signed in on. */
export function deviceName(userAgent: string | null): string {
  const ua = userAgent || '';
  const system = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS X|Macintosh/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : '';
  const browser = /Edg|EdgiOS/.test(ua) ? 'Edge' : /OPR|OPiOS/.test(ua) ? 'Opera' : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /Firefox|FxiOS/.test(ua) ? 'Firefox' : /Chrome|CriOS/.test(ua) ? 'Chrome' : /Safari/.test(ua) ? 'Safari' : '';
  return [browser, system].filter(Boolean).join(' on ') || 'Unknown device';
}

/** Signs this browser in and puts the cookie on the response. */
export async function signInOn(response: NextResponse, request: Request, staff: Staff): Promise<{ newDevice: boolean }> {
  const known = (await cookies()).get(DEVICE_COOKIE)?.value;
  const deviceSecret = looksLikeSecret(known) ? known : newSecret();
  const { secret, newDevice } = await startSession(staff.id, { secret: deviceSecret, name: deviceName(request.headers.get('user-agent')) });
  // Never readable by page scripts, and never sent along by another site's form.
  const options = { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax' as const, path: '/' };
  response.cookies.set(SESSION_COOKIE, secret, { ...options, maxAge: SESSION_DAYS * 86_400 });
  response.cookies.set(DEVICE_COOKIE, deviceSecret, { ...options, maxAge: 400 * 86_400 });
  return { newDevice };
}

export async function signOutOn(response: NextResponse): Promise<void> {
  const secret = (await cookies()).get(SESSION_COOKIE)?.value;
  if (isDbConfigured && looksLikeSecret(secret)) await endSession(secret).catch((error) => console.error('[admin] Could not end the session:', error));
  response.cookies.set(SESSION_COOKIE, '', { httpOnly: true, expires: new Date(0), path: '/' });
}
