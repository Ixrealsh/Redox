import type {
  RelayApiCollection,
  RelayApiDelivery,
  RelayAreaOption,
  RelayLandmarkOption,
  RelayPickupPoint
} from './relay-shared.ts';

/**
 * Server-side client for the Relay Dispatch API (https://relay.shabs.dev/developers).
 *
 * The key never leaves the server: Relay refuses browsers on purpose, and a key
 * in client code could be copied and used to book riders on the shop's account.
 * Customers reach Relay only through this store's own API routes.
 */

const DEFAULT_BASE_URL = 'https://relay.shabs.dev/api/v1';

function apiKey(): string {
  return (process.env.RELAY_API_KEY || '').trim();
}

function baseUrl(): string {
  return (process.env.RELAY_API_URL || DEFAULT_BASE_URL).trim().replace(/\/+$/, '');
}

export function isRelayConfigured(): boolean {
  return apiKey().length > 10;
}

/** Test keys price deliveries and send updates but never reach a rider or customer. */
export function relayKeyMode(): 'test' | 'live' | null {
  const key = apiKey();
  if (!key) return null;
  if (key.startsWith('dsp_test_')) return 'test';
  if (key.startsWith('dsp_live_')) return 'live';
  return null;
}

export function relayWebhookSecret(): string {
  return (process.env.RELAY_WEBHOOK_SECRET || '').trim();
}

/** Relay's error, in its own plain words (safe to show staff, and usually customers). */
export class RelayError extends Error {
  code: string;
  status: number;
  field?: string;

  constructor(code: string, message: string, status: number, field?: string) {
    super(message);
    this.name = 'RelayError';
    this.code = code;
    this.status = status;
    this.field = field;
  }

  /** Our side or theirs is down, not something wrong with the request. */
  get retryable(): boolean {
    return this.status === 0 || this.status === 429 || this.status >= 500;
  }
}

interface RequestOptions {
  method?: 'GET' | 'POST';
  body?: unknown;
  idempotencyKey?: string;
  timeoutMs?: number;
  query?: Record<string, string | number | undefined>;
}

async function relayRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const key = apiKey();
  if (!key) throw new RelayError('not_configured', 'Relay Dispatch is not connected yet. Add RELAY_API_KEY.', 0);

  const url = new URL(`${baseUrl()}${path}`);
  for (const [name, value] of Object.entries(options.query || {})) {
    if (value !== undefined && value !== '') url.searchParams.set(name, String(value));
  }

  const headers: Record<string, string> = { Authorization: `Bearer ${key}`, Accept: 'application/json' };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey;

  let response: Response;
  try {
    response = await fetch(url, {
      method: options.method || 'GET',
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(options.timeoutMs ?? 10_000)
    });
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    throw new RelayError(
      timedOut ? 'timeout' : 'unreachable',
      timedOut ? 'Relay Dispatch took too long to answer.' : 'Relay Dispatch could not be reached.',
      0
    );
  }

  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const error = data && typeof data === 'object' ? (data as { error?: { code?: string; message?: string; field?: string } }).error : undefined;
    throw new RelayError(
      error?.code || (response.status >= 500 ? 'server_error' : 'invalid_request'),
      error?.message || `Relay Dispatch answered ${response.status}.`,
      response.status,
      error?.field
    );
  }
  return data as T;
}

// ── Prices and towns ───────────────────────────────────────────────

interface RawArea {
  area?: string;
  district?: string;
  price?: number;
  duration_min?: number;
  distance_km?: number;
  zone?: string;
  match?: string;
}

function toAreaOption(raw: RawArea): RelayAreaOption | null {
  if (typeof raw?.area !== 'string' || !raw.area.trim() || typeof raw.price !== 'number' || !Number.isFinite(raw.price)) return null;
  return {
    area: raw.area.trim(),
    district: typeof raw.district === 'string' ? raw.district : '',
    price: Math.round(raw.price * 100) / 100,
    minutes: typeof raw.duration_min === 'number' ? Math.round(raw.duration_min) : null,
    km: typeof raw.distance_km === 'number' ? Math.round(raw.distance_km * 10) / 10 : null,
    zone: typeof raw.zone === 'string' ? raw.zone : ''
  };
}

export interface RelayZone {
  id: string;
  name: string;
  maxKm: number | null;
  price: number;
}

export interface RelayPrices {
  currency: string;
  urgentFee: number;
  zones: RelayZone[];
  station: { name: string; area: string } | null;
  /** Extra per km for drop-offs far from Relay's station. Already inside every price Relay returns. */
  distanceFee: { freeKm: number; perKm: number; max: number } | null;
}

export async function getRelayPrices(timeoutMs = 8_000): Promise<RelayPrices> {
  const data = await relayRequest<{
    currency?: string;
    urgent_fee?: number;
    zones?: { id?: string; name?: string; max_km?: number | null; price?: number }[];
    station?: { name?: string; area?: string } | null;
    distance_fee?: { free_km?: number; per_km?: number; max?: number } | null;
  }>('/prices', { timeoutMs });
  const distance = data.distance_fee;
  return {
    currency: data.currency || 'GHS',
    urgentFee: typeof data.urgent_fee === 'number' ? data.urgent_fee : 0,
    zones: (data.zones || [])
      .filter((zone) => typeof zone.price === 'number')
      .map((zone) => ({ id: String(zone.id || ''), name: String(zone.name || zone.id || ''), maxKm: zone.max_km ?? null, price: zone.price as number })),
    station: data.station ? { name: String(data.station.name || ''), area: String(data.station.area || '') } : null,
    distanceFee: typeof distance?.per_km === 'number' && distance.per_km > 0
      ? { freeKm: Number(distance.free_km) || 0, perKm: distance.per_km, max: Number(distance.max) || 0 }
      : null
  };
}

export interface RelayCatalog {
  areas: RelayAreaOption[];
  urgentFee: number;
  fromPrice: number | null;
  currency: string;
}

const CATALOG_TTL_MS = 10 * 60 * 1000;
let catalogCache: { value: RelayCatalog; expiresAt: number } | null = null;
let catalogInFlight: Promise<RelayCatalog> | null = null;

/** Drops the saved price list, after a live quote showed it is out of date. */
export function forgetRelayCatalog(): void {
  catalogCache = null;
  landmarkCache.clear();
}

/**
 * Every Greater Accra town with its price from the shop, plus the urgent fee.
 * Prices rarely change, so one copy serves every shopper for a few minutes
 * instead of each one costing a Relay request.
 */
export async function getRelayCatalog(): Promise<RelayCatalog> {
  if (catalogCache && catalogCache.expiresAt > Date.now()) return catalogCache.value;
  if (catalogInFlight) return catalogInFlight;

  catalogInFlight = (async () => {
    const [rawAreas, prices] = await Promise.all([
      relayRequest<RawArea[] | { data?: RawArea[] }>('/areas', { timeoutMs: 12_000 }),
      getRelayPrices(12_000)
    ]);
    const list = Array.isArray(rawAreas) ? rawAreas : Array.isArray(rawAreas?.data) ? rawAreas.data : [];
    const seen = new Set<string>();
    const areas = list
      .map(toAreaOption)
      .filter((area): area is RelayAreaOption => {
        if (!area || seen.has(area.area.toLowerCase())) return false;
        seen.add(area.area.toLowerCase());
        return true;
      })
      .sort((a, b) => a.area.localeCompare(b.area));
    const value: RelayCatalog = {
      areas,
      urgentFee: prices.urgentFee,
      fromPrice: areas.length ? Math.min(...areas.map((area) => area.price)) : prices.zones[0]?.price ?? null,
      currency: prices.currency
    };
    catalogCache = { value, expiresAt: Date.now() + CATALOG_TTL_MS };
    return value;
  })().finally(() => {
    catalogInFlight = null;
  });

  return catalogInFlight;
}

export interface RelayPlaceSearch {
  outsideAccra: boolean;
  city: string | null;
  places: RelayAreaOption[];
}

/** Town search (`q`), or the town at a map pin (`lat`, `lng`) priced to the pin itself. */
export async function searchRelayPlaces(input: { q?: string; lat?: number; lng?: number }): Promise<RelayPlaceSearch> {
  const data = await relayRequest<{ outside_accra?: boolean; city?: string | null; places?: RawArea[] }>('/places', {
    query: { q: input.q, lat: input.lat, lng: input.lng },
    timeoutMs: 8_000
  });
  return {
    outsideAccra: data.outside_accra === true,
    city: typeof data.city === 'string' ? data.city : null,
    places: (data.places || []).map(toAreaOption).filter((area): area is RelayAreaOption => Boolean(area)).slice(0, 12)
  };
}

export interface RelayLandmarkList {
  landmarks: RelayLandmarkOption[];
  /** Map credit that must be shown wherever the landmarks are. */
  attribution: string;
}

const LANDMARK_TTL_MS = 10 * 60 * 1000;
const MAX_CACHED_TOWNS = 300;
const landmarkCache = new Map<string, { value: RelayLandmarkList; expiresAt: number }>();

/**
 * Well-known places near a town, each priced to its exact spot, for the
 * customer to pick as their landmark. Empty when Relay knows none there, or
 * when its server does not have landmarks yet: they only ever add to checkout.
 */
export async function getRelayLandmarks(area: string): Promise<RelayLandmarkList> {
  const key = area.trim().toLowerCase();
  const cached = landmarkCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  let value: RelayLandmarkList;
  try {
    const data = await relayRequest<{
      landmarks?: { name?: string; kind?: string; lat?: number; lng?: number; price?: number; duration_min?: number }[];
      attribution?: string;
    }>('/landmarks', { query: { area: area.trim(), limit: 10 }, timeoutMs: 8_000 });
    value = {
      landmarks: (data.landmarks || []).flatMap((raw) =>
        typeof raw.name === 'string' && raw.name.trim() && typeof raw.lat === 'number' && typeof raw.lng === 'number' && typeof raw.price === 'number'
          ? [{
              name: raw.name.replace(/\s+/g, ' ').trim().slice(0, 120),
              kind: typeof raw.kind === 'string' ? raw.kind.replace(/_/g, ' ') : '',
              lat: raw.lat,
              lng: raw.lng,
              price: Math.round(raw.price * 100) / 100,
              minutes: typeof raw.duration_min === 'number' ? Math.round(raw.duration_min) : null
            }]
          : []),
      attribution: typeof data.attribution === 'string' ? data.attribution : '© OpenStreetMap contributors'
    };
  } catch (error) {
    if (!(error instanceof RelayError) || error.status !== 404) throw error;
    value = { landmarks: [], attribution: '' };
  }

  // An empty answer is not kept, so a town Relay fills in later shows up at once.
  if (value.landmarks.length > 0) {
    if (landmarkCache.size >= MAX_CACHED_TOWNS) landmarkCache.delete(landmarkCache.keys().next().value as string);
    landmarkCache.set(key, { value, expiresAt: Date.now() + LANDMARK_TTL_MS });
  }
  return value;
}

export interface RelayQuote {
  price: number;
  area: string;
  zone: string;
  minutes: number | null;
  km: number | null;
}

/**
 * The exact price of a delivery from the shop to this town, or to the exact
 * spot when a landmark was chosen. "The quote is exactly what the delivery costs."
 */
export async function quoteRelay(input: { area: string; lat?: number; lng?: number; urgent: boolean }): Promise<RelayQuote> {
  const spot = input.lat !== undefined && input.lng !== undefined ? { lat: input.lat, lng: input.lng } : {};
  const data = await relayRequest<{
    price?: number;
    zone?: string;
    duration_min?: number;
    distance_km?: number;
    dropoff?: { area?: string };
  }>('/quote', {
    method: 'POST',
    body: { dropoff: { area: input.area, ...spot }, urgent: input.urgent },
    timeoutMs: 10_000
  });
  if (typeof data.price !== 'number' || !Number.isFinite(data.price)) {
    throw new RelayError('server_error', 'Relay Dispatch did not return a price.', 502);
  }
  return {
    price: Math.round(data.price * 100) / 100,
    area: typeof data.dropoff?.area === 'string' && data.dropoff.area ? data.dropoff.area : input.area,
    zone: data.zone || '',
    minutes: typeof data.duration_min === 'number' ? Math.round(data.duration_min) : null,
    km: typeof data.distance_km === 'number' ? data.distance_km : null
  };
}

// ── What the shop offers: riders, pickup points ────────────────────

export interface RelayFulfilment {
  /** Riders to the customer's door. Off when the shop is pickup-only in Relay. */
  doorstep: boolean;
  points: RelayPickupPoint[];
}

const FULFILMENT_TTL_MS = 60 * 1000;
let fulfilmentCache: { value: RelayFulfilment; expiresAt: number } | null = null;

/**
 * How the shop has set itself up in Relay. Kept for a minute, so a point opened
 * or closed there reaches checkout almost at once; `fresh` skips the saved copy
 * for the moment money is about to change hands.
 */
export async function getRelayFulfilment(options: { fresh?: boolean } = {}): Promise<RelayFulfilment> {
  if (!options.fresh && fulfilmentCache && fulfilmentCache.expiresAt > Date.now()) return fulfilmentCache.value;
  const data = await relayRequest<{
    express?: boolean;
    collection?: {
      id?: string; name?: string; area?: string; address?: string; hours?: string;
      fee_pesewas?: number; hold_hours?: number; paused?: boolean; version?: string;
    }[];
  }>('/fulfillment-options', { timeoutMs: 8_000 });
  const value: RelayFulfilment = {
    doorstep: data.express !== false,
    points: (data.collection || []).flatMap((raw) =>
      raw.paused !== true && typeof raw.id === 'string' && typeof raw.version === 'string' && typeof raw.name === 'string' &&
      typeof raw.fee_pesewas === 'number' && Number.isFinite(raw.fee_pesewas)
        ? [{
            id: raw.id,
            name: raw.name,
            area: raw.area || '',
            address: raw.address || '',
            hours: raw.hours || '',
            fee: raw.fee_pesewas / 100,
            holdHours: Number(raw.hold_hours) || 0,
            version: raw.version
          }]
        : [])
  };
  fulfilmentCache = { value, expiresAt: Date.now() + FULFILMENT_TTL_MS };
  return value;
}

// ── Deliveries ─────────────────────────────────────────────────────

export async function createRelayDelivery(body: unknown, idempotencyKey: string): Promise<RelayApiDelivery> {
  return relayRequest<RelayApiDelivery>('/deliveries', { method: 'POST', body, idempotencyKey, timeoutMs: 12_000 });
}

export async function getRelayDelivery(id: string, timeoutMs = 8_000): Promise<RelayApiDelivery> {
  return relayRequest<RelayApiDelivery>(`/deliveries/${encodeURIComponent(id)}`, { timeoutMs });
}

export async function cancelRelayDelivery(id: string, reason?: string): Promise<{ id: string; status: string }> {
  return relayRequest<{ id: string; status: string }>(`/deliveries/${encodeURIComponent(id)}/cancel`, {
    method: 'POST',
    body: reason && reason.trim().length >= 2 ? { reason: reason.trim().slice(0, 200) } : {},
    timeoutMs: 10_000
  });
}

/** The delivery Relay already holds for an order, the live one first. Null when there is none. */
export async function findRelayDelivery(orderRef: string): Promise<RelayApiDelivery | null> {
  const list = await relayRequest<{ data?: RelayApiDelivery[] }>('/deliveries', { query: { order_ref: orderRef, limit: 20 }, timeoutMs: 8_000 });
  const found = (list.data || []).filter((delivery) => typeof delivery?.id === 'string');
  return found.find((delivery) => delivery.status !== 'cancelled' && delivery.status !== 'returned') || found[0] || null;
}

// ── Pickup orders ──────────────────────────────────────────────────

export async function createRelayCollection(body: unknown, idempotencyKey: string): Promise<RelayApiCollection> {
  return relayRequest<RelayApiCollection>('/collections', { method: 'POST', body, idempotencyKey, timeoutMs: 12_000 });
}

/** Relay sends no status updates for pickup orders, so their status is always asked for. */
export async function getRelayCollection(id: string, timeoutMs = 8_000): Promise<RelayApiCollection> {
  return relayRequest<RelayApiCollection>(`/collections/${encodeURIComponent(id)}`, { timeoutMs });
}

/** The pickup order Relay already holds for an order, an open one first. Null when there is none. */
export async function findRelayCollection(orderRef: string): Promise<RelayApiCollection | null> {
  for (const view of ['open', 'closed']) {
    const list = await relayRequest<{ collections?: RelayApiCollection[] }>('/collections', { query: { view, order_ref: orderRef }, timeoutMs: 8_000 });
    const found = (list.collections || []).find((collection) => typeof collection?.id === 'string');
    if (found) return found;
  }
  return null;
}
