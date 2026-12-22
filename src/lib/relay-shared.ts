import { RELAY_PROMISE_HOURS } from './delivery.ts';

/**
 * Relay Dispatch: rider delivery across Greater Accra, and collection from
 * Relay's staffed pickup points.
 * API guide: https://relay.shabs.dev/developers
 *
 * The shop promises delivery within 12 hours of booking (Express goes first in
 * the rider's run). It is never "same day", so nothing here may say so.
 *
 * The parts of the integration that are pure data — no network, no secrets —
 * so the browser, the server and the tests all share one definition of what a
 * Relay delivery looks like and what each status means.
 */

export const RELAY_STATUSES = [
  'received',
  'assigned',
  'picked_up',
  'on_the_way',
  'delivered',
  'failed',
  'returned',
  'cancelled'
] as const;

export type RelayStatus = (typeof RELAY_STATUSES)[number];

const STATUS_SET = new Set<string>(RELAY_STATUSES);

export function isRelayStatus(value: unknown): value is RelayStatus {
  return typeof value === 'string' && STATUS_SET.has(value);
}

/** A Greater Accra town with Relay's price from the shop. */
export interface RelayAreaOption {
  area: string;
  district: string;
  /** GH₵, zone price from the shop's pickup station. */
  price: number;
  /** Ride time estimate, minutes. */
  minutes: number | null;
  km: number | null;
  zone: string;
}

/** A well-known place the rider can aim for. Its exact spot sets the price. */
export interface RelayLandmark {
  name: string;
  lat: number;
  lng: number;
}

export interface RelayLandmarkOption extends RelayLandmark {
  /** Relay's word for it: "mall", "hospital", "junction"… */
  kind: string;
  /** GH₵ to this exact spot, which can differ from the town's own price. */
  price: number;
  minutes: number | null;
}

/** A staffed place where customers collect their order, as the shop set it up in Relay. */
export interface RelayPickupPoint {
  id: string;
  name: string;
  area: string;
  address: string;
  hours: string;
  /** GH₵ to collect here. Zero is free. */
  fee: number;
  /** How long the point keeps an order once it is ready. */
  holdHours: number;
  /** Changes whenever anything above does, so nobody books details they never saw. */
  version: string;
}

export const RELAY_PICKUP_STATUSES = ['awaiting_point', 'ready', 'collected', 'cancelled', 'returned'] as const;

export type RelayPickupStatus = (typeof RELAY_PICKUP_STATUSES)[number];

export function isRelayPickupStatus(value: unknown): value is RelayPickupStatus {
  return typeof value === 'string' && (RELAY_PICKUP_STATUSES as readonly string[]).includes(value);
}

/** The pickup point an order goes to, as it was when the customer chose it, and how far it has got. */
export interface RelayPickupInfo extends RelayPickupPoint {
  status?: RelayPickupStatus;
  readyAt?: string | null;
  /** The point returns the order to the shop after this. */
  collectBy?: string | null;
}

/** Relay's own record of a pickup order, as the API returns it (fields we use). */
export interface RelayApiCollection {
  id: string;
  order_ref?: string | null;
  status?: string;
  test?: boolean;
  price?: number;
  /** The customer's page. It shows their pickup code, so treat it as private. */
  tracking_url?: string | null;
  ready_at?: string | null;
  collect_by?: string | null;
}

/** Relay's own record of a delivery, as the API returns it (fields we use). */
export interface RelayApiDelivery {
  id: string;
  ref?: string;
  order_ref?: string | null;
  status?: string;
  test?: boolean;
  price?: number;
  zone?: string;
  duration_min?: number | null;
  urgent?: boolean;
  rider?: unknown;
  eta?: unknown;
  tracking_url?: string | null;
  failed_reason?: string | null;
  received_by?: string | null;
  /** The latest Relay's delivery promise allows. */
  due_by?: string | null;
  updated_at?: string;
  created_at?: string;
  /** Every status so far, oldest first. The last one is where the delivery is now. */
  events?: { status?: string; at?: string }[];
}

/** What an order remembers about its Relay delivery. Stored as JSON on the order. */
export interface RelayOrderInfo {
  /** Drop-off town, as Relay names it. For a pickup order, the point's area. */
  area: string;
  /** The landmark the customer chose. The fee was quoted to this exact spot. */
  landmark?: RelayLandmark;
  /** Set when the customer collects from a Relay pickup point instead of meeting a rider. */
  pickup?: RelayPickupInfo;
  /** GhanaPost GPS address, e.g. GA-123-4567. */
  digital?: string;
  urgent: boolean;
  /** The fee quoted at checkout, which the customer paid. */
  quotedPrice: number;
  zone?: string;
  /** Ride time estimate at checkout, minutes. */
  minutes?: number;

  /** A changed price the shop agreed to after the customer paid `quotedPrice`. */
  acceptedPrice?: number;

  // ── Set once a rider or a pickup is booked ──────────────────────
  /** Relay's id: `dl_…` for a rider, `cp_…` for a pickup order. */
  deliveryId?: string;
  /** Relay's short reference, e.g. DL-1027. */
  ref?: string;
  status?: RelayStatus;
  /** The customer's tracking page. It shows their delivery code, so treat it as private. */
  trackingUrl?: string;
  /** What Relay charged the shop for the delivery. */
  price?: number;
  test?: boolean;
  /** The rider's first name. */
  rider?: string | null;
  eta?: { from: string; to: string } | null;
  /** The latest Relay's delivery promise allows. */
  dueBy?: string | null;
  failedReason?: string | null;
  receivedBy?: string | null;
  /** Relay's `updated_at`; status updates older than this are ignored. */
  updatedAt?: string;
  dispatchedAt?: string;
  /** Bumped when a cancelled or returned delivery is booked again. */
  attempt?: number;

  // ── Bookkeeping ────────────────────────────────────────────────
  /** Why the last booking attempt failed, in Relay's plain words. */
  error?: string | null;
  /** Relay's code for it, e.g. `express_price_changed`. */
  errorCode?: string | null;
  /** What Relay charges now, when that is why the booking was refused. */
  newPrice?: number | null;
  lastAttemptAt?: string;
  /** Last time this order heard from Relay (webhook or refresh). */
  syncedAt?: string;
}

/** Customer-facing words for each status. Short on purpose. */
export const RELAY_STATUS_TEXT: Record<RelayStatus, { label: string; detail: string }> = {
  received: { label: 'Rider booked', detail: 'Finding the nearest rider' },
  assigned: { label: 'Rider assigned', detail: 'Coming to pick up your order' },
  picked_up: { label: 'Picked up', detail: 'Your order is with the rider' },
  on_the_way: { label: 'On the way', detail: 'Heading to you now' },
  delivered: { label: 'Delivered', detail: 'Handed over' },
  failed: { label: 'Attempt missed', detail: 'The rider will try again' },
  returned: { label: 'Returned', detail: 'Back at our shop. We will call you' },
  cancelled: { label: 'Rider cancelled', detail: 'Our team will arrange delivery' }
};

/** Customer-facing words for a pickup order. "Ready" is not "collected": the customer still has to come. */
export const RELAY_PICKUP_STATUS_TEXT: Record<RelayPickupStatus, { label: string; detail: string }> = {
  awaiting_point: { label: 'On its way to the pickup point', detail: 'You’ll get an SMS when it is ready to collect' },
  ready: { label: 'Ready to collect', detail: 'Bring the code from your SMS' },
  collected: { label: 'Collected', detail: 'Picked up from the point' },
  cancelled: { label: 'Pickup cancelled', detail: 'Our team will contact you' },
  returned: { label: 'Returned to our shop', detail: 'It was not collected in time. We will call you' }
};

export const RELAY_PICKUP_PROGRESS: { status: RelayPickupStatus; label: string }[] = [
  { status: 'awaiting_point', label: 'On its way' },
  { status: 'ready', label: 'Ready' },
  { status: 'collected', label: 'Collected' }
];

/** The usual path, for the customer's progress bar. */
export const RELAY_PROGRESS: { status: RelayStatus; label: string }[] = [
  { status: 'received', label: 'Booked' },
  { status: 'picked_up', label: 'Picked up' },
  { status: 'on_the_way', label: 'On the way' },
  { status: 'delivered', label: 'Delivered' }
];

export function relayProgressIndex(status: RelayStatus | undefined): number {
  switch (status) {
    case 'received':
    case 'assigned':
      return 0;
    case 'picked_up':
    case 'failed':
      return 1;
    case 'on_the_way':
      return 2;
    case 'delivered':
      return 3;
    default:
      return -1;
  }
}

/** Still moving: worth refreshing, and worth a live map. */
export function isRelayActive(status: RelayStatus | undefined): boolean {
  return status === 'received' || status === 'assigned' || status === 'picked_up' || status === 'on_the_way' || status === 'failed';
}

/** The same question for any Relay order, rider or pickup point. */
export function isRelayOrderActive(relay: Pick<RelayOrderInfo, 'deliveryId' | 'status' | 'pickup'> | undefined): boolean {
  if (!relay?.deliveryId) return false;
  if (!relay.pickup) return isRelayActive(relay.status);
  return !relay.pickup.status || relay.pickup.status === 'awaiting_point' || relay.pickup.status === 'ready';
}

/** Relay only lets a shop cancel before pickup. */
export function canCancelRelay(status: RelayStatus | undefined): boolean {
  return status === 'received' || status === 'assigned';
}

/** A delivery that ended without reaching the customer can be booked again. */
export function canRebookRelay(status: RelayStatus | RelayPickupStatus | undefined): boolean {
  return status === 'cancelled' || status === 'returned';
}

/** Refused because the price or the point changed after the customer paid: the shop has to agree first. */
export function needsRelayApproval(relay: Pick<RelayOrderInfo, 'errorCode' | 'newPrice'>): boolean {
  return typeof relay.newPrice === 'number' &&
    (relay.errorCode === 'express_price_changed' || relay.errorCode === 'pickup_price_changed' || relay.errorCode === 'pickup_point_changed');
}

/** The rider has the package, so a live position exists. */
export function relayHasLiveMap(status: RelayStatus | undefined): boolean {
  return status === 'assigned' || status === 'picked_up' || status === 'on_the_way';
}

const ORDER_RANK: Record<string, number> = { Pending: 0, Processing: 1, Shipped: 2, Delivered: 3 };

/**
 * The order status a Relay status implies, or null to leave the order alone.
 *
 * Only ever moves an order forward, and never touches one that is unpaid,
 * cancelled or already delivered. Failed, returned and cancelled deliveries are
 * for a person to decide, so they change nothing here.
 */
export function relayStatusToOrderStatus(status: RelayStatus | undefined, current: string): string | null {
  let target: string | null = null;
  // A delivery Relay has only just received leaves the order Pending; it moves
  // to Processing once a rider is actually assigned.
  if (status === 'assigned') target = 'Processing';
  else if (status === 'picked_up' || status === 'on_the_way') target = 'Shipped';
  else if (status === 'delivered') target = 'Delivered';
  return forwardOnly(target, current);
}

/** The same rule for a pickup order. At the point counts as shipped; only "collected" is delivered. */
export function relayPickupToOrderStatus(status: RelayPickupStatus | undefined, current: string): string | null {
  let target: string | null = null;
  // Waiting for the parcel at the point is the "just in" state: stays Pending.
  if (status === 'ready') target = 'Shipped';
  else if (status === 'collected') target = 'Delivered';
  return forwardOnly(target, current);
}

function forwardOnly(target: string | null, current: string): string | null {
  const from = ORDER_RANK[current];
  if (!target || from === undefined) return null;
  return ORDER_RANK[target] > from ? target : null;
}

/**
 * The order_ref Relay stores and sends back with every update: the order
 * number. A row without one is never booked (it is not paid); the fallback
 * cannot be mistaken for a real number, so its updates are ignored.
 */
export function relayOrderRef(order: { id: number; orderNumber?: string }): string {
  return order.orderNumber || `UNNUMBERED-${order.id}`;
}

/** Same order, same key: Relay answers a repeat with the delivery it already made. */
export function relayIdempotencyKey(orderId: number, attempt = 1): string {
  return attempt > 1 ? `redox-RD-${orderId}-r${attempt}` : `redox-RD-${orderId}`;
}

/** "GA-123-4567", or null when it does not look like a GhanaPost GPS address. Empty input gives "". */
export function normalizeGhanaPostAddress(raw: unknown): string | null {
  if (typeof raw !== 'string') return '';
  const compact = raw.toUpperCase().replace(/[\s_]+/g, '').replace(/–|—/g, '-');
  if (!compact) return '';
  const match = /^([A-Z]{2})-?(\d{1,4})-?(\d{4})$/.exec(compact);
  return match ? `${match[1]}-${match[2]}-${match[3]}` : null;
}

function clip(value: string, max: number): string {
  const clean = value.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
}

/** How the rider finds the customer: the landmark they picked, then anything they added. */
export function relayDirections(landmark: Pick<RelayLandmark, 'name'> | null | undefined, extra: string): string {
  const details = extra.replace(/\s+/g, ' ').trim();
  if (!landmark) return details;
  return details ? `Near ${landmark.name}. ${details}` : `Near ${landmark.name}`;
}

/** The price the shop has agreed to pay Relay for this order. */
export function agreedRelayPrice(relay: Pick<RelayOrderInfo, 'quotedPrice' | 'acceptedPrice'>): number {
  return relay.acceptedPrice ?? relay.quotedPrice;
}

interface DispatchableOrder {
  id: number;
  /** Every paid order has one; only paid orders are sent to Relay. */
  orderNumber?: string;
  customerName: string;
  customerPhone: string;
  shippingAddress: string;
  totalQuantity: number;
  items: { productName: string; color: string; size: string; quantity: number }[];
  relay?: RelayOrderInfo;
}

/** What the rider sees as the package: "2 items · Heavy Tee Black/L ×2". */
export function relayItemSummary(order: Pick<DispatchableOrder, 'items' | 'totalQuantity'>): string {
  const count = order.totalQuantity || order.items.reduce((sum, item) => sum + item.quantity, 0) || 1;
  const lines = order.items.map((item) => `${item.productName} ${item.color}/${item.size}${item.quantity > 1 ? ` x${item.quantity}` : ''}`);
  const summary = `${count} ${count === 1 ? 'item' : 'items'} · ${lines.join(', ')}`;
  return clip(lines.length ? summary : `${count} ${count === 1 ? 'item' : 'items'} · REDOXDESIGNX order`, 200);
}

/**
 * The body of `POST /deliveries` for a paid order, online or recorded by an admin.
 * Payment has already been confirmed, so nothing is collected at the door
 * and the shop settles the fee with Relay.
 *
 * `expected_price` is the fee the customer paid. If Relay's price has moved
 * since, Relay refuses the booking instead of charging the shop the difference.
 */
export function buildRelayDeliveryBody(order: DispatchableOrder) {
  const relay = order.relay;
  if (!relay?.area) throw new Error('This order has no Relay drop-off area.');
  const digital = normalizeGhanaPostAddress(relay.digital);
  const price = agreedRelayPrice(relay);
  return {
    customer: { name: clip(order.customerName, 120), phone: order.customerPhone.trim() },
    dropoff: {
      area: relay.area,
      ...(relay.landmark ? { lat: relay.landmark.lat, lng: relay.landmark.lng } : {}),
      landmark: clip(order.shippingAddress, 300),
      ...(digital ? { digital } : {})
    },
    item: relayItemSummary(order),
    collect: 0,
    order_ref: relayOrderRef(order),
    urgent: relay.urgent === true,
    // Orders from before prices were stored have none to check against.
    ...(price > 0 ? { expected_price: price } : {}),
    fee_paid_by: 'shop' as const,
    note: clip(`REDOXDESIGNX order ${relayOrderRef(order)}. Payment confirmed, nothing to collect.`, 500)
  };
}

/** The body of `POST /collections` for a paid order the customer collects from a pickup point. */
export function buildRelayCollectionBody(order: DispatchableOrder) {
  const pickup = order.relay?.pickup;
  if (!pickup) throw new Error('This order has no Relay pickup point.');
  return {
    point_id: pickup.id,
    point_version: pickup.version,
    expected_fee_pesewas: Math.round(pickup.fee * 100),
    customer: { name: clip(order.customerName, 120), phone: order.customerPhone.trim() },
    order_ref: relayOrderRef(order),
    item: relayItemSummary(order)
  };
}

function riderName(value: unknown): string | null {
  if (typeof value === 'string') return value.trim().slice(0, 60) || null;
  if (value && typeof value === 'object' && typeof (value as { name?: unknown }).name === 'string') {
    return ((value as { name: string }).name).trim().split(/\s+/)[0]?.slice(0, 60) || null;
  }
  return null;
}

function isoDate(value: unknown): string | null {
  return typeof value === 'string' && !Number.isNaN(new Date(value).getTime()) ? value : null;
}

function privateLink(value: unknown): string | undefined {
  return typeof value === 'string' && /^https:\/\//.test(value) ? value : undefined;
}

function etaWindow(value: unknown): { from: string; to: string } | null {
  if (!value || typeof value !== 'object') return null;
  const { from, to } = value as { from?: unknown; to?: unknown };
  return typeof from === 'string' && typeof to === 'string' ? { from, to } : null;
}

/**
 * A status update with the delivery's status as it stands, not as it was.
 *
 * Relay sends the status each update is about, but everything else, `updated_at`
 * included, as of sending. An update that waited in Relay's queue would look as
 * new as the latest one and take the order backwards; its `events` do not.
 */
export function withCurrentRelayStatus(delivery: RelayApiDelivery): RelayApiDelivery {
  const latest = Array.isArray(delivery.events) ? delivery.events.at(-1)?.status : undefined;
  return isRelayStatus(latest) ? { ...delivery, status: latest } : delivery;
}

/** Relay's delivery record, reduced to what the order keeps. Fields Relay left out are left out. */
export function toRelaySnapshot(delivery: RelayApiDelivery): Partial<RelayOrderInfo> {
  const snapshot: Partial<RelayOrderInfo> = { deliveryId: delivery.id };
  if (typeof delivery.ref === 'string') snapshot.ref = delivery.ref;
  if (isRelayStatus(delivery.status)) snapshot.status = delivery.status;
  const trackingUrl = privateLink(delivery.tracking_url);
  if (trackingUrl) snapshot.trackingUrl = trackingUrl;
  if (typeof delivery.price === 'number' && Number.isFinite(delivery.price)) snapshot.price = delivery.price;
  if (typeof delivery.test === 'boolean') snapshot.test = delivery.test;
  if ('rider' in delivery) snapshot.rider = riderName(delivery.rider);
  if ('eta' in delivery) snapshot.eta = etaWindow(delivery.eta);
  if ('due_by' in delivery) snapshot.dueBy = isoDate(delivery.due_by);
  if ('failed_reason' in delivery) snapshot.failedReason = typeof delivery.failed_reason === 'string' ? delivery.failed_reason : null;
  if ('received_by' in delivery) snapshot.receivedBy = typeof delivery.received_by === 'string' ? delivery.received_by : null;
  if (typeof delivery.updated_at === 'string') snapshot.updatedAt = delivery.updated_at;
  return snapshot;
}

/** The same for a pickup order. The point stays as the customer chose it. */
export function toRelayPickupSnapshot(collection: RelayApiCollection, pickup: RelayPickupInfo): Partial<RelayOrderInfo> {
  const snapshot: Partial<RelayOrderInfo> = {
    deliveryId: collection.id,
    pickup: {
      ...pickup,
      ...(isRelayPickupStatus(collection.status) ? { status: collection.status } : {}),
      readyAt: isoDate(collection.ready_at),
      collectBy: isoDate(collection.collect_by)
    }
  };
  const trackingUrl = privateLink(collection.tracking_url);
  if (trackingUrl) snapshot.trackingUrl = trackingUrl;
  if (typeof collection.price === 'number' && Number.isFinite(collection.price)) snapshot.price = collection.price;
  if (typeof collection.test === 'boolean') snapshot.test = collection.test;
  return snapshot;
}

/** A landmark from a browser, the database or Relay. Null unless it names a real spot. */
export function parseRelayLandmark(value: unknown): RelayLandmark | null {
  if (!value || typeof value !== 'object') return null;
  const { name, lat, lng } = value as { name?: unknown; lat?: unknown; lng?: unknown };
  const clean = typeof name === 'string' ? name.replace(/\s+/g, ' ').trim().slice(0, 120) : '';
  if (clean.length < 2 || typeof lat !== 'number' || typeof lng !== 'number') return null;
  // The bounds Relay accepts for Ghana; it checks Greater Accra itself.
  if (!(lat >= 4 && lat <= 8 && lng >= -3 && lng <= 2)) return null;
  return { name: clean, lat, lng };
}

function parseRelayPickup(value: unknown): RelayPickupInfo | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  if (typeof raw.id !== 'string' || !raw.id || typeof raw.version !== 'string' || typeof raw.fee !== 'number') return undefined;
  const text = (key: string) => (typeof raw[key] === 'string' ? (raw[key] as string) : '');
  return {
    id: raw.id,
    version: raw.version,
    fee: raw.fee,
    name: text('name'),
    area: text('area'),
    address: text('address'),
    hours: text('hours'),
    holdHours: typeof raw.holdHours === 'number' ? raw.holdHours : 0,
    status: isRelayPickupStatus(raw.status) ? raw.status : undefined,
    readyAt: isoDate(raw.readyAt),
    collectBy: isoDate(raw.collectBy)
  };
}

/** Reads the stored JSON back into shape. Anything unusable becomes undefined. */
export function parseRelayInfo(value: unknown): RelayOrderInfo | undefined {
  let input = value;
  if (typeof input === 'string') {
    try {
      input = JSON.parse(input);
    } catch {
      return undefined;
    }
  }
  if (!input || typeof input !== 'object') return undefined;
  const raw = input as Record<string, unknown>;
  if (typeof raw.area !== 'string' || !raw.area) return undefined;
  const text = (key: string) => (typeof raw[key] === 'string' && raw[key] ? (raw[key] as string) : undefined);
  const nullableText = (key: string) => (typeof raw[key] === 'string' ? (raw[key] as string) : raw[key] === null ? null : undefined);
  const num = (key: string) => (typeof raw[key] === 'number' && Number.isFinite(raw[key]) ? (raw[key] as number) : undefined);
  return {
    area: raw.area,
    landmark: parseRelayLandmark(raw.landmark) ?? undefined,
    pickup: parseRelayPickup(raw.pickup),
    digital: text('digital'),
    urgent: raw.urgent === true,
    quotedPrice: num('quotedPrice') ?? 0,
    acceptedPrice: num('acceptedPrice'),
    zone: text('zone'),
    minutes: num('minutes'),
    deliveryId: text('deliveryId'),
    ref: text('ref'),
    status: isRelayStatus(raw.status) ? raw.status : undefined,
    trackingUrl: text('trackingUrl'),
    price: num('price'),
    test: typeof raw.test === 'boolean' ? raw.test : undefined,
    rider: nullableText('rider'),
    eta: etaWindow(raw.eta),
    dueBy: isoDate(raw.dueBy) ?? undefined,
    failedReason: nullableText('failedReason'),
    receivedBy: nullableText('receivedBy'),
    updatedAt: text('updatedAt'),
    dispatchedAt: text('dispatchedAt'),
    attempt: num('attempt'),
    error: nullableText('error'),
    errorCode: nullableText('errorCode'),
    newPrice: num('newPrice'),
    lastAttemptAt: text('lastAttemptAt'),
    syncedAt: text('syncedAt')
  };
}

/** Relay's map-only page for a tracking link: no phone numbers, no delivery code. */
export function relayEmbedUrl(trackingUrl: string | undefined): string | null {
  if (!trackingUrl) return null;
  try {
    const url = new URL(trackingUrl);
    const code = url.pathname.replace(/^\/+|\/+$/g, '');
    if (url.protocol !== 'https:' || !/^[A-Za-z0-9_-]{4,64}$/.test(code)) return null;
    return `${url.origin}/embed/${code}`;
  } catch {
    return null;
  }
}

/** "3:10 – 3:30 pm" in Accra time (UTC all year). */
export function formatRelayEta(eta: { from: string; to: string } | null | undefined): string {
  if (!eta) return '';
  const from = new Date(eta.from);
  const to = new Date(eta.to);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) return '';
  const time = (date: Date, withPeriod: boolean) => {
    const parts = new Intl.DateTimeFormat('en-GB', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Africa/Accra' })
      .formatToParts(date);
    const hour = parts.find((part) => part.type === 'hour')?.value || '';
    const minute = parts.find((part) => part.type === 'minute')?.value || '00';
    const period = (parts.find((part) => part.type === 'dayPeriod')?.value || '').toLowerCase().replace(/\./g, '');
    return `${hour}:${minute}${withPeriod && period ? ` ${period}` : ''}`;
  };
  return `${time(from, false)} – ${time(to, true)}`;
}

const ACCRA_DAY = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Africa/Accra' });

/** "Sun 14 Dec" in Accra, or "today". Commas dropped: some browsers write "Sun, 14 Dec". */
function accraDay(date: Date, now: Date): string {
  const day = ACCRA_DAY.format(date).replace(',', '');
  return day === ACCRA_DAY.format(now).replace(',', '') ? 'today' : day;
}

/** The rider's window with its day, since a delivery can be booked for tomorrow: "Sun 14 Dec, 3:10 – 3:30 pm". */
export function formatRelayArrival(eta: { from: string; to: string } | null | undefined, now = new Date()): string {
  const window = formatRelayEta(eta);
  if (!eta || !window) return '';
  const day = accraDay(new Date(eta.from), now);
  return day === 'today' ? window : `${day}, ${window}`;
}

/** The last moment of a promise or a hold, e.g. "Sun 14 Dec, 3 pm". */
/**
 * When the customer was promised their parcel: RELAY_PROMISE_HOURS after
 * booking. Relay's `due_by` is booking + 48 hours for Standard (+ 24 for
 * Express), so the booking time is worked back from it and the shop's own,
 * shorter promise counted forward.
 */
export function relayPromisedBy(relay: { dueBy?: string | null; urgent?: boolean } | null | undefined): string | null {
  if (!relay?.dueBy) return null;
  const due = new Date(relay.dueBy);
  if (Number.isNaN(due.getTime())) return null;
  const relayHours = relay.urgent ? 24 : 48;
  return new Date(due.getTime() - (relayHours - RELAY_PROMISE_HOURS) * 60 * 60 * 1000).toISOString();
}

export function formatRelayDeadline(iso: string | null | undefined, now = new Date()): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-GB', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Africa/Accra' }).formatToParts(date);
  const part = (type: string) => parts.find((item) => item.type === type)?.value || '';
  const minute = part('minute');
  const time = `${part('hour')}${minute && minute !== '00' ? `:${minute}` : ''} ${part('dayPeriod').toLowerCase().replace(/\./g, '')}`;
  return `${accraDay(date, now)}, ${time.trim()}`;
}
