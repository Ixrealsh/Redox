import { NextResponse } from 'next/server';
import { requireStaff } from '@/lib/admin-auth';
import { getDbRelayOrderCounts, type RelayOrderCounts } from '@/lib/catalog-db';
import { getRelayFulfilment, getRelayPrices, isRelayConfigured, relayKeyMode, relayWebhookSecret, RelayError, type RelayFulfilment } from '@/lib/relay';
import { resolveSiteUrl } from '@/lib/site-url';

export const dynamic = 'force-dynamic';

/**
 * Relay Dispatch health for the admin panel: whether a key and a signing
 * secret are set, whether Relay accepts the key right now, the shop's prices,
 * and how many orders Relay is carrying. Never returns the key or the secret.
 */
export async function GET(request: Request) {
  const auth = await requireStaff(['delivery', 'orders_pack']);
  if ('response' in auth) return auth.response;

  const configured = isRelayConfigured();
  const status = {
    configured,
    mode: relayKeyMode(),
    webhookSecretSet: Boolean(relayWebhookSecret()),
    webhookUrl: `${resolveSiteUrl(request)}/api/relay/webhook`,
    connection: { ok: false, message: configured ? '' : 'No RELAY_API_KEY on the server yet.' },
    prices: null as Awaited<ReturnType<typeof getRelayPrices>> | null,
    /** Null when Relay could not say. */
    fulfilment: null as RelayFulfilment | null,
    orders: null as RelayOrderCounts | null,
    checkedAt: new Date().toISOString()
  };

  const [prices, orders, fulfilment] = await Promise.allSettled([
    configured ? getRelayPrices() : Promise.reject(new RelayError('not_configured', '', 0)),
    getDbRelayOrderCounts(),
    configured ? getRelayFulfilment({ fresh: true }) : Promise.reject(new RelayError('not_configured', '', 0))
  ]);

  if (orders.status === 'fulfilled') status.orders = orders.value;
  if (fulfilment.status === 'fulfilled') status.fulfilment = fulfilment.value;

  if (prices.status === 'fulfilled') {
    status.prices = prices.value;
    status.connection = { ok: true, message: 'Connected to Relay Dispatch.' };
  } else if (configured) {
    const error = prices.reason;
    status.connection = {
      ok: false,
      message: error instanceof RelayError
        ? error.code === 'invalid_key'
          ? 'Relay refused the key. Check RELAY_API_KEY, or make a new key in Relay: Businesses → your shop → Keys.'
          : error.message
        : 'Relay Dispatch could not be reached.'
    };
  }

  return NextResponse.json(status, { headers: { 'Cache-Control': 'no-store' } });
}
