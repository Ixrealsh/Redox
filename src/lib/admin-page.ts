import { redirect } from 'next/navigation';
import { currentSession, mayPass, type Needs } from '@/lib/admin-auth';
import type { Staff } from '@/lib/staff-permissions';

/** First line of every admin page: who is looking, or off to the sign-in screen. */
export async function staffPage(path: string, needs?: Needs): Promise<Staff> {
  const session = await currentSession();
  if (!session) redirect(`/admin/sign-in?next=${encodeURIComponent(path)}`);
  if (!mayPass(session.staff, needs)) redirect('/admin/no-access');
  return session.staff;
}

/** Only ever back into the admin, whatever the address bar says. */
export function safeNext(value: unknown): string {
  return typeof value === 'string' && /^\/admin(?:[/?][A-Za-z0-9/_?=&%.-]*)?$/.test(value) && !value.includes('//') && !value.startsWith('/admin/sign-in') ? value : '/admin';
}
