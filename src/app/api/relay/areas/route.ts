import { NextResponse } from 'next/server';
import { getDeliverySettings } from '@/lib/delivery-settings-db';
import { getRelayCatalog, getRelayFulfilment, isRelayConfigured, type RelayFulfilment } from '@/lib/relay';
import { rateLimit, requestKey } from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';

/**
 * Every Greater Accra town Relay delivers to, priced from the shop, for the
 * checkout's area search, plus the shop's open pickup points. The Relay key
 * stays on the server.
 */
export async function GET(request: Request) {
  if (!rateLimit(`relay-areas:${requestKey(request)}`, 60).allowed) {
    return NextResponse.json({ error: 'Too many requests. Please wait a moment.' }, { status: 429 });
  }

  try {
    const settings = await getDeliverySettings();
    if (!settings.relay.enabled || !isRelayConfigured()) {
      return NextResponse.json({ error: 'Accra rider delivery is not available right now.' }, { status: 404 });
    }
    const [catalog, fulfilment] = await Promise.all([
      getRelayCatalog(),
      // Riders are what this shop has always offered, so if Relay cannot say
      // what is switched on, carry on with those and leave pickup points out.
      getRelayFulfilment().catch((error: unknown): RelayFulfilment => {
        console.error('[relay] Could not read pickup points:', error);
        return { doorstep: true, points: [] };
      })
    ]);
    return NextResponse.json({
      ...catalog,
      doorstep: fulfilment.doorstep,
      points: settings.relay.pickup ? fulfilment.points : []
    }, {
      headers: { 'Cache-Control': 'private, max-age=60' }
    });
  } catch (error) {
    console.error('[relay] Could not load Accra areas:', error);
    return NextResponse.json({ error: 'Relay delivery is busy right now. Try again in a moment.' }, { status: 503 });
  }
}
