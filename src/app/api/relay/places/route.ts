import { NextResponse } from 'next/server';
import { getDeliverySettings } from '@/lib/delivery-settings-db';
import { getRelayCatalog, isRelayConfigured, RelayError, searchRelayPlaces } from '@/lib/relay';
import { rateLimit, requestKey } from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';

/** Greater Accra bounds, roughly. A pin outside them is not worth asking Relay about. */
function inGreaterAccra(lat: number, lng: number) {
  return lat > 5.45 && lat < 6.1 && lng > -0.6 && lng < 0.35;
}

/**
 * Town search by name (`?q=poku`) or by the customer's location (`?lat=&lng=`),
 * each with its Relay price. Also says when a town is outside Greater Accra.
 */
export async function GET(request: Request) {
  if (!rateLimit(`relay-places:${requestKey(request)}`, 40).allowed) {
    return NextResponse.json({ error: 'Too many searches. Please wait a moment.' }, { status: 429 });
  }

  const params = new URL(request.url).searchParams;
  const q = (params.get('q') || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  const lat = Number(params.get('lat'));
  const lng = Number(params.get('lng'));
  const hasPin = params.has('lat') && params.has('lng') && Number.isFinite(lat) && Number.isFinite(lng);

  if (!hasPin && q.length < 2) {
    return NextResponse.json({ error: 'Type at least two letters.' }, { status: 400 });
  }

  try {
    const settings = await getDeliverySettings();
    if (!settings.relay.enabled || !isRelayConfigured()) {
      return NextResponse.json({ error: 'Accra rider delivery is not available right now.' }, { status: 404 });
    }
    if (hasPin && !inGreaterAccra(lat, lng)) {
      return NextResponse.json({ outsideAccra: true, city: null, places: [] });
    }
    const result = await searchRelayPlaces(hasPin ? { lat, lng } : { q });
    if (hasPin) {
      // Relay prices a pin to the metre, but the customer is choosing a town and
      // the order is quoted for that town. Show the town's own price, so the
      // fee on screen is the fee they are charged.
      const { areas } = await getRelayCatalog();
      const byName = new Map(areas.map((area) => [area.area.toLowerCase(), area]));
      result.places = result.places.map((place) => byName.get(place.area.toLowerCase()) || place);
    }
    return NextResponse.json(result, { headers: { 'Cache-Control': 'private, max-age=60' } });
  } catch (error) {
    if (error instanceof RelayError && error.code === 'outside_accra') {
      return NextResponse.json({ outsideAccra: true, city: null, places: [] });
    }
    console.error('[relay] Place search failed:', error);
    return NextResponse.json({ error: 'Search is busy right now. Pick from the list instead.' }, { status: 503 });
  }
}
