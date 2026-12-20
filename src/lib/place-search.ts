import { dedupePlaces, toPlaceResult, type PlaceResult } from './places.ts';

const cache = new Map<string, { at: number; results: PlaceResult[] }>();
let queue: Promise<unknown> = Promise.resolve();
let lastCallAt = 0;

/** Shared by admin and bot: cached, Ghana-only, explicitly submitted searches. */
export async function searchGhanaPlaces(query: string, siteUrl: string) {
  const key = query.toLowerCase().trim();
  const run = queue.then(async () => {
    const cached = cache.get(key);
    if (cached && Date.now() - cached.at < 86_400_000) return cached.results;
    const wait = lastCallAt + 1100 - Date.now();
    if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
    const params = new URLSearchParams({ q: query, format: 'jsonv2', addressdetails: '1', countrycodes: 'gh', limit: '10', 'accept-language': 'en', dedupe: '1' });
    try {
      const response = await fetch(`https://nominatim.openstreetmap.org/search?${params}`, {
        headers: { 'User-Agent': `RedoxDesignx/1.0 (delivery lookup; ${siteUrl})`, Referer: siteUrl, Accept: 'application/json' },
        signal: AbortSignal.timeout(9000), cache: 'no-store'
      });
      if (!response.ok) throw new Error('Map search unavailable');
      const data = await response.json();
      const results = dedupePlaces((Array.isArray(data) ? data : []).map(toPlaceResult).filter((p): p is PlaceResult => Boolean(p)));
      if (cache.size >= 300) cache.delete(cache.keys().next().value!);
      cache.set(key, { at: Date.now(), results });
      return results;
    } finally { lastCallAt = Date.now(); }
  });
  queue = run.catch(() => undefined);
  return run;
}
