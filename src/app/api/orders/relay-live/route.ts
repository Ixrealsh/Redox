import { NextResponse } from 'next/server';
import { getDbOrderByPublicReference } from '@/lib/catalog-db';
import { rateLimit, requestKey } from '@/lib/rate-limit';
import { relayEmbedUrl, relayHasLiveMap } from '@/lib/relay-shared';

export const dynamic = 'force-dynamic';

/**
 * Opens the live rider map, or the page with the pickup code, for an order once
 * the person proves it is theirs with the last four digits of its phone number.
 *
 * Relay's tracking page shows the customer's four-digit handover code, and our
 * order numbers are sequential, so the link is never handed out on the order
 * number alone. (The customer also gets it from Relay by SMS.)
 */
export async function POST(request: Request) {
  const ip = requestKey(request);
  if (!rateLimit(`relay-live:${ip}`, 8, 10 * 60_000).allowed) {
    return NextResponse.json({ error: 'Too many tries. Please wait a few minutes.' }, { status: 429 });
  }

  const body = await request.json().catch(() => null);
  const reference = typeof body?.ref === 'string' ? body.ref.trim().slice(0, 80) : '';
  const last4 = typeof body?.last4 === 'string' ? body.last4.replace(/\D/g, '') : '';
  if (!reference || last4.length !== 4) {
    return NextResponse.json({ error: 'Enter the last 4 digits of your phone number.' }, { status: 400 });
  }
  // Per order too, so many addresses cannot share the guessing.
  if (!rateLimit(`relay-live-ref:${reference.toUpperCase()}`, 10, 30 * 60_000).allowed) {
    return NextResponse.json({ error: 'Too many tries for this order. Please wait a while.' }, { status: 429 });
  }

  try {
    const order = await getDbOrderByPublicReference(reference);
    const phoneDigits = (order?.customerPhone || '').replace(/\D/g, '');
    if (!order || phoneDigits.length < 4 || !phoneDigits.endsWith(last4)) {
      return NextResponse.json({ error: 'Those digits don’t match this order’s phone number.' }, { status: 403 });
    }
    const relay = order.relay;
    if (relay?.pickup) {
      if (!relay.trackingUrl || relay.pickup.status !== 'ready') {
        return NextResponse.json({ error: 'Your pickup code shows here once the order is ready.' }, { status: 409 });
      }
      return NextResponse.json({ trackingUrl: relay.trackingUrl }, { headers: { 'Cache-Control': 'no-store' } });
    }
    const embedUrl = relayEmbedUrl(relay?.trackingUrl);
    if (!relay?.trackingUrl || !embedUrl || !relayHasLiveMap(relay.status)) {
      return NextResponse.json({ error: 'The live map opens once a rider has your order.' }, { status: 409 });
    }
    return NextResponse.json({ embedUrl, trackingUrl: relay.trackingUrl }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('[relay] Live map lookup failed:', error);
    return NextResponse.json({ error: 'Tracking is busy right now. Try again shortly.' }, { status: 503 });
  }
}
