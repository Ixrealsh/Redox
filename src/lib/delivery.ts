export const GHANA_REGIONS = [
  'Greater Accra', 'Ashanti', 'Western', 'Eastern', 'Central', 'Volta',
  'Northern', 'Upper East', 'Upper West', 'Savannah', 'North East',
  'Bono', 'Bono East', 'Ahafo', 'Western North', 'Oti'
] as const;

export type GhanaRegion = (typeof GHANA_REGIONS)[number];

/**
 * How an order travels.
 *
 * - `location`  a town the merchant listed, at the price they set for it.
 * - `standard`  free delivery to a bus station (unlisted town, eligible region).
 * - `urgent`    priority station delivery, charged on top.
 * - `none`      no scheduled option; the team calls to arrange delivery.
 * - `relay`     rider across Greater Accra within 12 hours, booked with Relay Dispatch.
 * - `relay-pickup` the customer collects from one of the shop's Relay pickup points.
 * - `station`   fixed GH₵10 delivery to a chosen station outside Greater Accra.
 * - `store-pickup` the customer collects from the shop's own store, free, once it is ready.
 */
export type DeliveryMethod = 'none' | 'standard' | 'urgent' | 'location' | 'relay' | 'relay-pickup' | 'station' | 'store-pickup';

export const RELAY_DELIVERY_LABEL = 'Relay delivery';
export const RELAY_EXPRESS_LABEL = 'Relay express';
export const RELAY_PICKUP_LABEL = 'Pickup point';

/** How long after booking an Accra customer is promised their parcel. */
export const RELAY_PROMISE_HOURS = 12;
/** The shop's promise, counted from booking. Never say "same day": Relay does not offer it. */
export const RELAY_STANDARD_TIME = `Within ${RELAY_PROMISE_HOURS} hours`;
/** Express has the same promise, but goes first in the rider's run. */
export const RELAY_EXPRESS_TIME = `Within ${RELAY_PROMISE_HOURS} hours, first in line`;
/** Delivery to one of the shop's listed places in Accra: the same promise as a rider. */
export const ACCRA_DELIVERY_TIME = RELAY_STANDARD_TIME;
/** Station delivery to a town outside Greater Accra. */
export const OUTSIDE_ACCRA_DELIVERY_TIME = 'Within 24 hours';
/** The customer collects whenever it suits them. */
export const STORE_PICKUP_TIME = 'Pick up anytime';

/** Carried by Relay, whether a rider brings it or a pickup point hands it over. */
export function usesRelay(method: DeliveryMethod | undefined): boolean {
  return method === 'relay' || method === 'relay-pickup';
}

/** How the shop uses Relay Dispatch. The API key itself lives in the server's environment. */
export interface RelaySettings {
  /** Offer Relay to Accra customers at checkout (shown first). */
  enabled: boolean;
  /** Book the rider as soon as the payment is confirmed. */
  autoDispatch: boolean;
  /** Offer Relay's express option, for its flat urgent fee. */
  urgent: boolean;
  /** Offer the pickup points set up in Relay. Shows nothing until the shop adds one there. */
  pickup: boolean;
}

export const DEFAULT_RELAY_SETTINGS: RelaySettings = { enabled: true, autoDispatch: true, urgent: true, pickup: true };

/**
 * Whether paid Relay orders get a rider booked on their own. Off whenever the
 * shop has switched Relay off, so "off" really means no new riders; deliveries
 * already on the road carry on and keep reporting their status.
 */
export function relayAutoBookingOn(settings: Pick<DeliverySettings, 'relay'>): boolean {
  return settings.relay.enabled && settings.relay.autoDispatch;
}

export function normalizeRelaySettings(value: unknown): RelaySettings {
  const input = value && typeof value === 'object' ? (value as Partial<Record<keyof RelaySettings, unknown>>) : {};
  return {
    enabled: input.enabled !== false,
    autoDispatch: input.autoDispatch !== false,
    urgent: input.urgent !== false,
    pickup: input.pickup !== false
  };
}

export const STORE_PICKUP_LABEL = 'Pick up at our store';
export const STORE_PICKUP_DETAIL = 'Free. Pick up anytime that suits you. We’ll text you when it’s ready.';

/** The shop's own store, where customers can collect their order themselves. */
export interface StorePickupSettings {
  /** Offer "Pick up at our store" at checkout. Shown only once an address is saved. */
  enabled: boolean;
  /** What customers call the place: "Redox store, Osu". */
  name: string;
  /** Street address or landmark customers can find. */
  address: string;
  /** Opening hours for collection: "Mon–Sat, 10am–6pm". */
  hours: string;
  /** What the customer is told about collecting: "Pick up anytime that suits you". */
  readyTime: string;
  /** Optional link to the store on Google Maps or similar. */
  mapUrl: string;
}

/**
 * The shop's store as listed publicly (Google Maps "redoxdesignx", WhatsApp
 * Business, Yandex). Used until the admin saves their own details in
 * Delivery → Store pickup; anything they save there replaces it.
 */

/** The default before store pickup became "anytime"; see normalizeStorePickup. */
const LEGACY_STORE_READY_TIME = 'Ready within 24 hours';

export const DEFAULT_STORE_PICKUP: StorePickupSettings = {
  enabled: true,
  name: 'RedoxDesignX store',
  address: 'Christal Heights Street, Amasaman, Accra',
  hours: '',
  readyTime: 'Pick up anytime that suits you',
  mapUrl: 'https://www.google.com/maps/search/?api=1&query=redoxdesignx'
};

/** Fallback name when an admin clears the name field. */
const STORE_NAME_FALLBACK = 'Our store';

/** Shortest address a customer could actually find. */
export const MIN_STORE_ADDRESS_LENGTH = 5;

/** Only a plain https link: anything else could run script when clicked. */
export function cleanMapUrl(value: unknown): string {
  const url = cleanText(value, 300);
  if (!/^https:\/\/[^\s<>"'`]+$/i.test(url)) return '';
  try {
    return new URL(url).protocol === 'https:' ? url : '';
  } catch {
    return '';
  }
}

export function normalizeStorePickup(value: unknown): StorePickupSettings {
  const input = value && typeof value === 'object' ? (value as Partial<Record<keyof StorePickupSettings, unknown>>) : {};
  // Nothing saved yet: the shop's public listing. Once the admin saves, their
  // values win, even an empty one (an empty address hides store pickup).
  const saved = typeof input.address === 'string';
  if (!saved) return { ...DEFAULT_STORE_PICKUP, enabled: input.enabled !== false };
  return {
    enabled: input.enabled !== false,
    name: cleanText(input.name, 80) || STORE_NAME_FALLBACK,
    address: cleanText(input.address, 200),
    hours: cleanText(input.hours, 120),
    // The old default ("Ready within 24 hours") was never the shop's choice:
    // stores that kept it get the current default.
    readyTime: typeof input.readyTime === 'string' && input.readyTime.trim() !== LEGACY_STORE_READY_TIME
      ? cleanText(input.readyTime, 80)
      : DEFAULT_STORE_PICKUP.readyTime,
    mapUrl: cleanMapUrl(input.mapUrl)
  };
}

/** Whether checkout can offer store pickup: switched on, with an address to send people to. */
export function storePickupAvailable(settings: Pick<DeliverySettings, 'storePickup'>): boolean {
  return settings.storePickup.enabled && settings.storePickup.address.length >= MIN_STORE_ADDRESS_LENGTH;
}

/** Written on the order, so the team, receipts and tracking all say where. */
export function storePickupAddress(store: Pick<StorePickupSettings, 'name' | 'address'>): string {
  return `Store pickup: ${[store.name, store.address].filter(Boolean).join(', ')}`;
}

export const FREE_STATION_DELIVERY_LABEL = 'Free Delivery to Station';
export const URGENT_STATION_DELIVERY_LABEL = 'Urgent Delivery to Station';
export const OUTSIDE_ACCRA_STATION_DELIVERY_FEE = 10;
export const OUTSIDE_ACCRA_STATION_DELIVERY_LABEL = 'Station delivery';
export const FREE_STATION_DELIVERY_DETAILS = 'Station deliveries run on Monday, Wednesday and Friday via VIP, OA and Express Bus.';

export const MAX_DELIVERY_FEE = 10000;
export const MAX_DELIVERY_LOCATIONS = 300;

/** A town or city the merchant delivers to, with its own price. */
export interface DeliveryLocation {
  /** Stable key the checkout sends back. Never shown to customers. */
  id: string;
  /** Town or city, as customers know it: "Kumasi", "East Legon". */
  name: string;
  region: GhanaRegion;
  /** Delivery charge in GH₵. Zero means free. */
  fee: number;
  /** Optional one-liner for customers: "VIP station pickup, Mon/Wed/Fri". */
  note: string;
  /** Hidden from checkout without losing the price the merchant set. */
  active: boolean;
  /** Shown first to customers, under "Popular". */
  featured: boolean;
  /** The town or city an area belongs to, e.g. "Kumasi" for Adum. */
  area: string;
  /** Map pin from OpenStreetMap. Lets customers find their closest place. */
  lat?: number;
  lon?: number;
  /** OpenStreetMap object id the place was picked from, e.g. "N5531053289". */
  osmId?: string;
}

export interface DeliverySettings {
  eligibleRegions: string[];
  urgentFee: number;
  locations: DeliveryLocation[];
  /**
   * Whether a customer whose town is not listed can still check out by naming
   * it. They then get the regional rule (free station delivery or a call from
   * the team), exactly as before locations existed.
   */
  allowUnlisted: boolean;
  /** Show the shop's listed places and regional delivery route at checkout. */
  otherDeliveryEnabled: boolean;
  /** Offer customers "Find the closest place to me" using their phone's location. */
  useLocation: boolean;
  /** Relay Dispatch for Greater Accra. To customers, `enabled` also means the server holds a key. */
  relay: RelaySettings;
  /** Collect from the shop's own store. */
  storePickup: StorePickupSettings;
}

export const DEFAULT_DELIVERY_SETTINGS: DeliverySettings = {
  eligibleRegions: GHANA_REGIONS.filter((region) => region !== 'Greater Accra'),
  urgentFee: 0,
  locations: [],
  allowUnlisted: true,
  otherDeliveryEnabled: false,
  useLocation: true,
  relay: DEFAULT_RELAY_SETTINGS,
  storePickup: DEFAULT_STORE_PICKUP
};

const REGION_SET = new Set<string>(GHANA_REGIONS);

export function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

function cleanText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

function slugify(value: string): string {
  return value.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
}

/** A readable, stable id for a new location. */
export function makeLocationId(name: string, region: string): string {
  return `${slugify(name) || 'town'}-${slugify(region) || 'gh'}`.slice(0, 60);
}

export function normalizeDeliveryLocation(value: unknown): DeliveryLocation | null {
  if (!value || typeof value !== 'object') return null;
  const input = value as Partial<Record<keyof DeliveryLocation, unknown>>;
  const name = cleanText(input.name, 80);
  const region = cleanText(input.region, 40);
  const fee = Number(input.fee);
  if (name.length < 2 || !REGION_SET.has(region) || !Number.isFinite(fee) || fee < 0 || fee > MAX_DELIVERY_FEE) {
    return null;
  }
  const rawId = typeof input.id === 'string' ? input.id.trim() : '';
  const lat = Number(input.lat);
  const lon = Number(input.lon);
  const pinned = input.lat !== undefined && input.lat !== null && input.lon !== undefined && input.lon !== null &&
    Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
  const osmId = typeof input.osmId === 'string' && /^[NWR]\d{1,15}$/.test(input.osmId) ? input.osmId : undefined;
  const area = cleanText(input.area, 80);
  return {
    id: /^[a-z0-9][a-z0-9-]{0,59}$/i.test(rawId) ? rawId : makeLocationId(name, region),
    name,
    region: region as GhanaRegion,
    fee: roundMoney(fee),
    note: cleanText(input.note, 160),
    active: input.active !== false,
    featured: input.featured === true,
    area: area.toLowerCase() === name.toLowerCase() ? '' : area,
    ...(pinned ? { lat: Math.round(lat * 1e6) / 1e6, lon: Math.round(lon * 1e6) / 1e6 } : {}),
    ...(osmId ? { osmId } : {})
  };
}

export function normalizeDeliverySettings(value: unknown): DeliverySettings {
  const input = value && typeof value === 'object' ? value as Partial<DeliverySettings> : {};
  const allowed = new Set<string>(DEFAULT_DELIVERY_SETTINGS.eligibleRegions);
  const eligibleRegions = Array.isArray(input.eligibleRegions)
    ? [...new Set(input.eligibleRegions.filter((region): region is string => typeof region === 'string' && allowed.has(region)))]
    : [...DEFAULT_DELIVERY_SETTINGS.eligibleRegions];
  const fee = Number(input.urgentFee);

  const locations: DeliveryLocation[] = [];
  const seenIds = new Set<string>();
  const seenPlaces = new Set<string>();
  for (const raw of Array.isArray(input.locations) ? input.locations : []) {
    const location = normalizeDeliveryLocation(raw);
    if (!location) continue;
    // The same town twice in one region would show customers two prices.
    const place = `${location.name.toLowerCase()}|${location.region}`;
    if (seenPlaces.has(place)) continue;
    let id = location.id;
    for (let n = 2; seenIds.has(id); n += 1) id = `${location.id.slice(0, 55)}-${n}`;
    seenIds.add(id);
    seenPlaces.add(place);
    locations.push({ ...location, id });
    if (locations.length >= MAX_DELIVERY_LOCATIONS) break;
  }

  return {
    eligibleRegions,
    urgentFee: Number.isFinite(fee) && fee > 0 ? roundMoney(Math.min(fee, MAX_DELIVERY_FEE)) : 0,
    locations,
    allowUnlisted: input.allowUnlisted !== false,
    otherDeliveryEnabled: input.otherDeliveryEnabled === true,
    useLocation: input.useLocation !== false,
    relay: normalizeRelaySettings(input.relay),
    storePickup: normalizeStorePickup(input.storePickup)
  };
}

/** What customers may pick from: active locations, alphabetical. */
export function activeLocations(settings: DeliverySettings): DeliveryLocation[] {
  return settings.locations
    .filter((location) => location.active)
    .sort((a, b) => a.name.localeCompare(b.name) || a.region.localeCompare(b.region));
}

/** "Adum, Kumasi, Ashanti" — repeats dropped, so a region named as a place reads once. */
export function locationLabel(location: Pick<DeliveryLocation, 'name' | 'region'> & { area?: string }): string {
  const parts: string[] = [];
  for (const part of [location.name, location.area, location.region]) {
    if (part && !parts.some((existing) => existing.toLowerCase() === part.toLowerCase())) parts.push(part);
  }
  return parts.join(', ');
}

export function isStationRegion(region: string, settings: DeliverySettings): boolean {
  return region !== 'Greater Accra' && settings.eligibleRegions.includes(region);
}

export function urgentAvailableFor(region: string, settings: DeliverySettings): boolean {
  return isStationRegion(region, settings) && settings.urgentFee > 0;
}

/** The regional rule: free station delivery, urgent station delivery, or a call from the team. */
export function deliveryQuote(
  region: string,
  requested: 'standard' | 'urgent' | undefined,
  settings: DeliverySettings
): { method: DeliveryMethod; fee: number; error?: string } {
  const eligible = isStationRegion(region, settings);
  if (!eligible) {
    return requested === 'urgent'
      ? { method: 'none', fee: 0, error: 'Urgent Delivery to Station is not available for this region.' }
      : { method: 'none', fee: 0 };
  }
  if (requested === 'urgent') {
    return settings.urgentFee > 0
      ? { method: 'urgent', fee: settings.urgentFee }
      : { method: 'standard', fee: 0, error: 'Urgent Delivery to Station is not available right now.' };
  }
  return { method: 'standard', fee: 0 };
}

export interface CheckoutDeliveryRequest {
  /** A listed location, when the customer picked one. */
  locationId?: string;
  /** The region, used only when no location was picked. */
  region: string;
  requested?: 'standard' | 'urgent';
}

export interface CheckoutDeliveryQuote {
  method: DeliveryMethod;
  fee: number;
  error?: string;
  location?: DeliveryLocation;
  /** What to record as the order's city — from the merchant's list, never the browser's text. */
  shippingCity: string;
}

/**
 * Prices delivery for a checkout. The server calls this with its own copy of
 * the settings, so the fee charged is always the one the merchant set.
 */
export function quoteCheckoutDelivery(
  request: CheckoutDeliveryRequest,
  settings: DeliverySettings
): CheckoutDeliveryQuote {
  const listed = activeLocations(settings);

  if (request.locationId) {
    const location = listed.find((candidate) => candidate.id === request.locationId);
    if (!location) {
      return {
        method: 'none',
        fee: 0,
        shippingCity: request.region,
        error: 'That delivery location is no longer available. Please choose another one.'
      };
    }
    const shippingCity = locationLabel(location);
    if (request.requested === 'urgent') {
      return urgentAvailableFor(location.region, settings)
        ? { method: 'urgent', fee: roundMoney(location.fee + settings.urgentFee), location, shippingCity }
        : { method: 'location', fee: location.fee, location, shippingCity, error: 'Urgent delivery is not available for this location.' };
    }
    return { method: 'location', fee: location.fee, location, shippingCity };
  }

  if (listed.length > 0 && !settings.allowUnlisted) {
    return { method: 'none', fee: 0, shippingCity: request.region, error: 'Please choose your delivery location from the list.' };
  }

  return { ...deliveryQuote(request.region, request.requested, settings), shippingCity: request.region };
}

/** Customer- and admin-facing wording for how an order is delivered. */
export function describeDelivery(
  method: DeliveryMethod | undefined,
  fee = 0,
  options: { urgent?: boolean } = {}
): { label: string; detail: string } {
  switch (method) {
    case 'relay':
      return {
        label: options.urgent ? RELAY_EXPRESS_LABEL : RELAY_DELIVERY_LABEL,
        detail: options.urgent
          ? `Priority rider across Accra within ${RELAY_PROMISE_HOURS} hours. Tracking link by SMS.`
          : `Rider across Accra within ${RELAY_PROMISE_HOURS} hours. Tracking link by SMS.`
      };
    case 'relay-pickup':
      return { label: RELAY_PICKUP_LABEL, detail: 'Collect from the pickup point. You’ll get an SMS when it is ready.' };
    case 'store-pickup':
      return { label: STORE_PICKUP_LABEL, detail: STORE_PICKUP_DETAIL };
    case 'urgent':
      return { label: URGENT_STATION_DELIVERY_LABEL, detail: 'Priority delivery. Our team will confirm the earliest time.' };
    case 'standard':
      return { label: FREE_STATION_DELIVERY_LABEL, detail: FREE_STATION_DELIVERY_DETAILS };
    case 'station':
      return {
        label: OUTSIDE_ACCRA_STATION_DELIVERY_LABEL,
        detail: 'Fixed GH₵10 delivery to your chosen station outside Greater Accra, within 24 hours. Our team will call to confirm the station.'
      };
    case 'location':
      return { label: fee > 0 ? 'Delivery' : 'Free delivery', detail: 'Delivered to your chosen town.' };
    default:
      return { label: 'Delivery', detail: 'Our team will call you to arrange delivery.' };
  }
}

export function normalizeDeliveryMethod(value: unknown): DeliveryMethod {
  return value === 'urgent' || value === 'standard' || value === 'location' || value === 'relay' || value === 'relay-pickup' || value === 'station' || value === 'store-pickup' ? value : 'none';
}
