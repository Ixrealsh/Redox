import { NextResponse } from 'next/server';
import { signOutOn } from '@/lib/admin-auth';

export const dynamic = 'force-dynamic';

export async function POST() {
  const response = NextResponse.json({ success: true });
  await signOutOn(response);
  return response;
}
