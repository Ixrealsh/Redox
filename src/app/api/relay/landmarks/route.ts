import { NextResponse } from 'next/server';
import { getDeliverySettings } from '@/lib/delivery-settings-db';
import { getRelayLandmarks, isRelayConfigured } from '@/lib/relay';
import { rateLimit, requestKey } from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';

const NONE = { landmarks: [], attribution: '' };

/**
 * Well-known places near a Greater Accra town (`?area=Madina`), each priced to
 * its exact spot, fetched from Relay for the customer to pick as their Nearby
 * Landmark. They are a help, never a requirement: when Relay cannot be reached
 * the answer is a 502 (so the checkout can retry) and the customer can still
 * describe the place in their own words.
 */
export async function GET(request: Request) {
  if (!rateLimit(`relay-landmarks:${requestKey(request)}`, 40).allowed) {
    return NextResponse.json({ error: 'Too many requests. Please wait a moment.' }, { status: 429 });
  }

  const area = (new URL(request.url).searchParams.get('area') || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  if (area.length < 2) return NextResponse.json({ error: 'Choose an area first.' }, { status: 400 });

  try {
    const settings = await getDeliverySettings();
    if (!settings.relay.enabled || !isRelayConfigured()) return NextResponse.json(NONE);
    return NextResponse.json(await getRelayLandmarks(area), { headers: { 'Cache-Control': 'private, max-age=300' } });
  } catch (error) {
    console.error('[relay] Could not load landmarks:', error);
    return NextResponse.json({ ...NONE, error: 'Landmarks are not available right now.' }, { status: 502 });
  }
}
