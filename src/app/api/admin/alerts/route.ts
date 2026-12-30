import { NextResponse } from 'next/server';
import { deviceName, requireStaff } from '@/lib/admin-auth';
import { forgetPhone, getPushPublicKey, savePhone, testPhone } from '@/lib/alerts';
import { allowTry } from '@/lib/staff-db';
import { isPushEndpoint, isPushTarget } from '@/lib/web-push';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const no = (error: string, status: number) => NextResponse.json({ error }, { status });

/** The key a phone needs to turn alerts on. */
export async function GET() {
  const auth = await requireStaff();
  if ('response' in auth) return auth.response;
  try {
    return NextResponse.json({ key: await getPushPublicKey() }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('[alerts] No key:', error);
    return no('Alerts are not ready. Try again in a minute.', 503);
  }
}

export async function POST(request: Request) {
  const auth = await requireStaff();
  if ('response' in auth) return auth.response;
  const body = await request.json().catch(() => null);
  try {
    if (body?.action === 'on') {
      const target = { endpoint: body.endpoint, p256dh: body.p256dh, auth: body.auth };
      if (!isPushTarget(target)) return no('This browser can’t get alerts.', 400);
      await savePhone(auth.staff.id, target, deviceName(request.headers.get('user-agent')));
      return NextResponse.json({ success: true });
    }
    if (!isPushEndpoint(body?.endpoint)) return no('This browser can’t get alerts.', 400);
    if (body.action === 'off') {
      await forgetPhone(auth.staff.id, body.endpoint);
      return NextResponse.json({ success: true });
    }
    if (body.action === 'test') {
      if (!(await allowTry(`alert-test:${auth.staff.id}`, 10, 15))) return no('That is enough tests for now.', 429);
      return (await testPhone(auth.staff.id, body.endpoint)) ? NextResponse.json({ success: true }) : no('The test did not arrive. Turn alerts off and on again.', 502);
    }
    return no('Unknown request.', 400);
  } catch (error) {
    console.error('[alerts] Failed:', error);
    return no('That did not work. Try again.', 503);
  }
}
