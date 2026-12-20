import { authorizeBot, signBotQuote } from '@/lib/bot-integration';
import { getDeliverySettings } from '@/lib/delivery-settings-db';
import { activeLocations } from '@/lib/delivery';
import { getRelayCatalog, isRelayConfigured } from '@/lib/relay';
import { searchGhanaPlaces } from '@/lib/place-search';
import { rankLocations, type BotLocation } from '@/lib/bot-location';
import { resolveSiteUrl } from '@/lib/site-url';

export const dynamic = 'force-dynamic';
// Spelling hints only. A match still needs a customer choice and a live quote.
const hints = [
  ['East Legon', 'Accra', 'Greater Accra'], ['Legon', 'Accra', 'Greater Accra'],
  ['Accra', '', 'Greater Accra'], ['Tema', '', 'Greater Accra'],
  ['Kumasi', '', 'Ashanti'], ['Adum', 'Kumasi', 'Ashanti'],
  ['Cape Coast', '', 'Central'], ['Tamale', '', 'Northern'],
  ['Koforidua', '', 'Eastern'], ['Takoradi', '', 'Western'],
  ['Ho', '', 'Volta'], ['Sunyani', '', 'Bono']
];
export async function GET(request: Request) {
  const denied = authorizeBot(request); if (denied) return denied;
  const params = new URL(request.url).searchParams;
  const query = (params.get('query') || '').trim();
  const region = (params.get('region') || '').trim();
  if (query.length < 2 || query.length > 100 || region.length > 60) return Response.json({ error: 'Send a town or area name (2–100 characters).' }, { status: 400 });
  try {
    const settings = await getDeliverySettings();
    const known: BotLocation[] = settings.otherDeliveryEnabled ? activeLocations(settings).map(p => ({ town: p.name, city: p.area || '', region: p.region, deliveryMode: 'standard', deliveryLocationId: p.id, source: 'Store delivery list' })) : [];
    if (settings.relay.enabled && isRelayConfigured()) {
      const relay = await getRelayCatalog().catch(() => null);
      for (const p of relay?.areas || []) known.push({ town: p.area, city: '', region: 'Greater Accra', deliveryMode: 'relay', relayArea: p.area, source: 'Relay delivery list' });
    }
    let matches = rankLocations(query, known, region);
    if (!matches.length) {
      matches = rankLocations(query, hints.map(([town, city, region]) => ({
        town, city, region, source: 'Suggested spelling',
        deliveryMode: region === 'Greater Accra' ? 'standard' : 'outside-accra'
      })), region).filter(p => p.town.length >= 4 || p.town.toLowerCase() === query.toLowerCase());
    }
    let mapUnavailable = false;
    if (!matches.length) {
      try {
        const places = await searchGhanaPlaces([query, region].filter(Boolean).join(', '), resolveSiteUrl(request));
        matches = places.filter(p => p.region).slice(0, 5).map(p => ({ town: p.name, city: p.area || '', region: p.region!, deliveryMode: p.region === 'Greater Accra' ? 'standard' : 'outside-accra', source: 'OpenStreetMap (delivery availability checked at preview)' }));
      } catch { mapUnavailable = true; }
    }
    return Response.json({ locations: matches.map(location => ({ ...location, token: signBotQuote({ kind: 'location', location, expires: Date.now() + 86_400_000 }) })), mapUnavailable, attribution: 'Map results © OpenStreetMap contributors' }, { headers: { 'Cache-Control': 'no-store' } });
  } catch { return Response.json({ error: 'Location lookup is unavailable. Please try again.' }, { status: 503 }); }
}
