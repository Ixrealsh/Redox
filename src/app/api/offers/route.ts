import { NextResponse } from 'next/server';
import { z } from 'zod';
import { isDbConfigured } from '@/lib/db';
import { findOffer, shopOffers } from '@/lib/discounts-db';
import { priceOrderDraft } from '@/lib/order-pricing';
import { orderItemSchema, toRequestedLines } from '@/lib/order-schema';
import { rateLimit, requestKey } from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';

export async function GET() {
  if (!isDbConfigured) return NextResponse.json({ offers: [], codes: false });
  try {
    return NextResponse.json(await shopOffers(), { headers: { 'Cache-Control': 'public, max-age=0, s-maxage=15, stale-while-revalidate=30' } });
  } catch (error) {
    console.error('[offers] Could not list discounts:', error);
    return NextResponse.json({ error: 'Discounts are unavailable for a moment.' }, { status: 503 });
  }
}

const schema = z.object({
  items: z.array(orderItemSchema).min(1).max(50),
  phone: z.string().max(100).optional(),
  code: z.string().max(40).optional(),
  deliveryFee: z.number().finite().min(0).max(10_000).nullish()
});

/** What this basket gets. Only for the eye: checkout works it out again. */
export async function POST(request: Request) {
  // Many shoppers share one address on mobile networks, so this only stops guessing codes by the hundred.
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Check the bag.' }, { status: 400 });
  const { phone, code, deliveryFee } = parsed.data;
  if (!rateLimit(`offers:${requestKey(request)}`, 240).allowed || (code && !rateLimit(`offer-code:${requestKey(request)}`, 90).allowed)) {
    return NextResponse.json({ error: 'Too many tries. Wait a minute.' }, { status: 429 });
  }
  if (!isDbConfigured) return NextResponse.json({ offer: null, nudge: null, codeError: null });
  try {
    const pricing = await priceOrderDraft(toRequestedLines({ items: parsed.data.items }), { allowOutOfStock: true });
    if (!pricing.ok) return NextResponse.json({ offer: null, nudge: null, codeError: null });
    return NextResponse.json(await findOffer(pricing.draft.offerLines, { phone, code, fee: deliveryFee ?? null }), { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('[offers] Could not work out a discount:', error);
    return NextResponse.json({ error: 'Discounts are unavailable for a moment.' }, { status: 503 });
  }
}
