/**
 * Relay Dispatch: rider delivery across Greater Accra in 24–48 hours.
 * API guide: https://relay.shabs.dev/developers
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
  updated_at?: string;
  created_at?: string;
}

/** What an order remembers about its Relay delivery. Stored as JSON on the order. */
export interface RelayOrderInfo {
  /** Drop-off town, as Relay names it. */
  area: string;
  /** GhanaPost GPS address, e.g. GA-123-4567. */
  digital?: string;
  urgent: boolean;
  /** The fee quoted at checkout, which the customer paid. */
  quotedPrice: number;
  zone?: string;
  /** Ride time estimate at checkout, minutes. */
  minutes?: number;

  // ── Set once a rider is booked ──────────────────────────────────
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

/** Relay only lets a shop cancel before pickup. */
export function canCancelRelay(status: RelayStatus | undefined): boolean {
  return status === 'received' || status === 'assigned';
}

/** A delivery that ended without reaching the customer can be booked again. */
export function canRebookRelay(status: RelayStatus | undefined): boolean {
  return status === 'cancelled' || status === 'returned';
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
  const from = ORDER_RANK[current];
  if (from === undefined) return null;
  let target: string | null = null;
  if (status === 'received' || status === 'assigned') target = 'Processing';
  else if (status === 'picked_up' || status === 'on_the_way') target = 'Shipped';
  else if (status === 'delivered') target = 'Delivered';
  if (!target) return null;
  return ORDER_RANK[target] > from ? target : null;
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

interface DispatchableOrder {
  id: number;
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
 */
export function buildRelayDeliveryBody(order: DispatchableOrder) {
  const relay = order.relay;
  if (!relay?.area) throw new Error('This order has no Relay drop-off area.');
  const digital = normalizeGhanaPostAddress(relay.digital);
  return {
    customer: { name: clip(order.customerName, 120), phone: order.customerPhone.trim() },
    dropoff: {
      area: relay.area,
      landmark: clip(order.shippingAddress, 300),
      ...(digital ? { digital } : {})
    },
    item: relayItemSummary(order),
    collect: 0,
    order_ref: `RD-${order.id}`,
    urgent: relay.urgent === true,
    fee_paid_by: 'shop' as const,
    note: clip(`REDOXDESIGNX order RD-${order.id}. Payment confirmed, nothing to collect.`, 500)
  };
}

function riderName(value: unknown): string | null {
  if (typeof value === 'string') return value.trim().slice(0, 60) || null;
  if (value && typeof value === 'object' && typeof (value as { name?: unknown }).name === 'string') {
    return ((value as { name: string }).name).trim().split(/\s+/)[0]?.slice(0, 60) || null;
  }
  return null;
}

function etaWindow(value: unknown): { from: string; to: string } | null {
  if (!value || typeof value !== 'object') return null;
  const { from, to } = value as { from?: unknown; to?: unknown };
  return typeof from === 'string' && typeof to === 'string' ? { from, to } : null;
}

/** Relay's delivery record, reduced to what the order keeps. Fields Relay left out are left out. */
export function toRelaySnapshot(delivery: RelayApiDelivery): Partial<RelayOrderInfo> {
  const snapshot: Partial<RelayOrderInfo> = { deliveryId: delivery.id };
  if (typeof delivery.ref === 'string') snapshot.ref = delivery.ref;
  if (isRelayStatus(delivery.status)) snapshot.status = delivery.status;
  if (typeof delivery.tracking_url === 'string' && /^https:\/\//.test(delivery.tracking_url)) snapshot.trackingUrl = delivery.tracking_url;
  if (typeof delivery.price === 'number' && Number.isFinite(delivery.price)) snapshot.price = delivery.price;
  if (typeof delivery.test === 'boolean') snapshot.test = delivery.test;
  if ('rider' in delivery) snapshot.rider = riderName(delivery.rider);
  if ('eta' in delivery) snapshot.eta = etaWindow(delivery.eta);
  if ('failed_reason' in delivery) snapshot.failedReason = typeof delivery.failed_reason === 'string' ? delivery.failed_reason : null;
  if ('received_by' in delivery) snapshot.receivedBy = typeof delivery.received_by === 'string' ? delivery.received_by : null;
  if (typeof delivery.updated_at === 'string') snapshot.updatedAt = delivery.updated_at;
  return snapshot;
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
    digital: text('digital'),
    urgent: raw.urgent === true,
    quotedPrice: num('quotedPrice') ?? 0,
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
    failedReason: nullableText('failedReason'),
    receivedBy: nullableText('receivedBy'),
    updatedAt: text('updatedAt'),
    dispatchedAt: text('dispatchedAt'),
    attempt: num('attempt'),
    error: nullableText('error'),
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
