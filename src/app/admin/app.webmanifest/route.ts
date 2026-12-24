import type { NextRequest } from 'next/server';
import { isAdminSessionValid } from '@/lib/admin-auth';
import { buildAdminManifest } from '@/lib/admin-app';

/**
 * The admin app's manifest, for a signed-in admin only. The console links it
 * with credentials after sign-in; anyone without a valid admin session gets a
 * plain 404, so there is nothing for a customer or a stranger to install.
 */
export function GET(request: NextRequest) {
  if (!isAdminSessionValid(request.cookies.get('admin_session')?.value)) {
    return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
  }

  return new Response(JSON.stringify(buildAdminManifest(request.nextUrl.origin)), {
    headers: {
      'Content-Type': 'application/manifest+json; charset=utf-8',
      'Cache-Control': 'private, no-store'
    }
  });
}
