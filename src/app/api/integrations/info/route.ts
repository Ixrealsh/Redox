import { authorizeBot } from '@/lib/bot-integration';
import { getDeliverySettings } from '@/lib/delivery-settings-db';
import { activeLocations, storePickupAvailable } from '@/lib/delivery';
import { getRelayCatalog, isRelayConfigured } from '@/lib/relay';

export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  const denied = authorizeBot(request); if (denied) return denied;
  try {
    const settings = await getDeliverySettings();
    const enabled = settings.relay.enabled && isRelayConfigured();
    const relayAreas = enabled ? await getRelayCatalog().catch(() => ({ error: 'Live rider quotes unavailable' })) : null;
    return Response.json({ delivery: { ...settings, locations: activeLocations(settings), relay: { ...settings.relay, enabled }, storePickup: { ...settings.storePickup, enabled: storePickupAvailable(settings) } }, relayAreas }, { headers: { 'Cache-Control': 'no-store' } });
  }
  catch { return Response.json({ error: 'Delivery settings unavailable.' }, { status: 503 }); }
}
