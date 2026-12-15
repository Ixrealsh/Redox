import { NextResponse } from 'next/server';
import { getDeliverySettings } from '@/lib/delivery-settings-db';
import { getRelayCatalog, isRelayConfigured } from '@/lib/relay';
import { rateLimit, requestKey } from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';

/**
 * Every Greater Accra town Relay delivers to, priced from the shop, for the
 * checkout's area search. The Relay key stays on the server.
 */
export async function GET(request: Request) {
  if (!rateLimit(`relay-areas:${requestKey(request)}`, 60).allowed) {
    return NextResponse.json({ error: 'Too many requests. Please wait a moment.' }, { status: 429 });
  }

  try {
    const settings = await getDeliverySettings();
    if (!settings.relay.enabled || !isRelayConfigured()) {
      return NextResponse.json({ error: 'Accra delivery is not available right now.' }, { status: 404 });
    }
    const catalog = await getRelayCatalog();
    return NextResponse.json(catalog, {
      headers: { 'Cache-Control': 'private, max-age=120' }
    });
  } catch (error) {
    console.error('[relay] Could not load Accra areas:', error);
    return NextResponse.json({ error: 'Accra delivery is busy right now. Try again in a moment.' }, { status: 503 });
  }
}
