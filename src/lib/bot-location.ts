export interface BotLocation {
  town: string;
  city: string;
  region: string;
  deliveryMode: 'standard' | 'relay' | 'outside-accra';
  deliveryLocationId?: string;
  relayArea?: string;
  source: string;
}

const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
export function locationScore(query: string, name: string) {
  const a = normalize(query), b = normalize(name);
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (b.includes(a) || a.includes(b)) return 0.85;
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = row[0]; row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const old = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1)); diagonal = old;
    }
  }
  return 1 - row[b.length] / Math.max(a.length, b.length);
}

export function rankLocations(query: string, locations: BotLocation[], region = '') {
  return locations.map(location => ({ location, score: locationScore(query, location.town) + (region && normalize(region) === normalize(location.region) ? 0.05 : 0) }))
    .filter(item => item.score >= 0.65).sort((a, b) => b.score - a.score).slice(0, 5).map(item => item.location);
}
