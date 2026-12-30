import { requireStaff } from '@/lib/admin-auth';
import { searchGhanaPlaces } from '@/lib/place-search';
import { rateLimit, requestKey } from '@/lib/rate-limit';
import { resolveSiteUrl } from '@/lib/site-url';

export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  const auth = await requireStaff(['delivery', 'orders_sell']);
  if ('response' in auth) return auth.response;
  const query = (new URL(request.url).searchParams.get('q') || '').replace(/\s+/g, ' ').trim();
  if (query.length < 2 || query.length > 100) return Response.json({ error: 'Type at least 2 letters of a town, area or station.' }, { status: 400 });
  if (!rateLimit(`admin-places:${requestKey(request)}`, 30, 60_000).allowed) return Response.json({ error: 'Too many searches. Please wait.' }, { status: 429 });
  try { return Response.json({ results: await searchGhanaPlaces(query, resolveSiteUrl(request)) }); }
  catch { return Response.json({ error: 'Map search is unavailable. Try again or add the place by hand.' }, { status: 503 }); }
}
