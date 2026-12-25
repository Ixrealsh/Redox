'use client';

import { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import Image from 'next/image';
import type { Product, Drop, Collection, LookbookIssue, Order } from '@/types/product';
import type { OrderPaymentSummary } from '@/lib/order-receipt';
import type { WaitlistSignup } from '@/lib/catalog-db';
import { formatCurrency } from '@/lib/format';
import { describeDelivery, FREE_STATION_DELIVERY_LABEL, OUTSIDE_ACCRA_STATION_DELIVERY_LABEL, STORE_PICKUP_LABEL, URGENT_STATION_DELIVERY_LABEL, usesRelay } from '@/lib/delivery';
import { getProductStockSummary, visibleProducts } from '@/lib/inventory';
import { sumOrderExtras } from '@/lib/order-schema';
import { formatAdminDateTime, revenueForRange, type RevenueRange } from '@/lib/admin-metrics';
import { AUTO_DELIVER_AFTER_HOURS, autoDeliveryDueAt, formatTimeLeft, isAutoDeliveryDue } from '@/lib/auto-delivery';
import { resolveHero, type HeroPick } from '@/lib/hero-product';
import { moveToFront } from '@/lib/product-order';
import {
  describeNewlyPaid,
  findNewlyPaidOrders,
  isPaymentCheckDue,
  ORDER_POLL_MS,
  PAYMENT_CHECK_STORAGE_KEY,
  paidOrderIds,
  RESYNC_ON_RETURN_MS
} from '@/lib/order-auto-sync';
import { CreateOrderModal, type CreatedOrderResult } from './CreateOrderModal';
import { PhonePayment } from './PhonePayment';
import { isPhonePayment } from '@/lib/in-person-payment';
import { orderLabel } from '@/lib/order-reference';
import { isClearable, MIN_CLEANUP_AGE_HOURS, SINGLE_ORDER_CRITERIA } from '@/lib/order-cleanup-rules';
import { CleanupOrdersModal } from './CleanupOrdersModal';
import { SmsOrderEditor } from './SmsOrderEditor';
import { BotPanel } from './BotPanel';
import { DeliverySettingsPanel } from './DeliverySettingsPanel';
import { RelayOrderCell } from './RelayOrderCell';
import { ProductOrderPanel } from './ProductOrderPanel';
import { HomepagePicturePanel } from './HomepagePicturePanel';
import { AdminInstallBanner } from './AdminInstall';
import { OrderDateFilters, useOrderView } from './OrderDateFilters';
import { AdminNavbar, type AdminCommand, type AdminSection } from './AdminNavbar';
import styles from './Admin.module.css';

interface AdminDashboardProps {
  isDbConnected: boolean;
  isCloudinaryConnected: boolean;
  initialProducts: Product[];
  initialDrops: Drop[];
  initialCollections: Collection[];
  initialLookbooks: LookbookIssue[];
  initialWaitlist: WaitlistSignup[];
  /** What the owner put in the homepage picture. Empty means the site chooses. */
  initialHeroPicks: HeroPick[];
  /** Arrived from the "Change this picture" link on the homepage. */
  openHomepagePicture?: boolean;
}

type AdminStockStatus = 'in_stock' | 'out_of_stock';

interface AdminSizeStock {
  size: string;
  stockStatus: AdminStockStatus;
  stockQuantity: string;
}

interface AdminColorVariant {
  colorName: string;
  imageUrls: string[];
  sizes: AdminSizeStock[];
}

const defaultSizes = ['S', 'M', 'L', 'XL', 'XXL'];

function createSizeRows(sizes = defaultSizes): AdminSizeStock[] {
  return sizes.map((size) => ({
    size,
    stockStatus: 'in_stock',
    stockQuantity: ''
  }));
}

function slugify(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
}

const BRAND_PHONE = '+233 55 805 8348';
const BRAND_URL = 'https://redoxdesignx.com';

/** Escape user-supplied text before it lands in the print document's markup. */
function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function ghs(amount: number): string {
  return `GH₵${Number(amount || 0).toFixed(2)}`;
}

// ----------------------------------------------------------------
// Payment presentation
// ----------------------------------------------------------------

export type PaymentFilter = 'all' | 'paid' | 'unpaid' | 'attention' | 'failed' | 'unconfirmed' | 'instore';

interface PaymentBadgeStyle {
  label: string;
  color: string;
  background: string;
}

/**
 * One place that decides how a payment state looks, so the table, the filters
 * and the printed slip can never disagree about whether an order is paid.
 */
function paymentBadge(order: Order): PaymentBadgeStyle {
  switch (order.paymentStatus) {
    case 'paid':
      return { label: '✓ PAID', color: '#10b981', background: 'rgba(16, 185, 129, 0.16)' };
    case 'failed':
      return { label: '✕ PAYMENT FAILED', color: '#ef4444', background: 'rgba(239, 68, 68, 0.16)' };
    case 'abandoned':
      return { label: '○ ABANDONED', color: '#9ca3af', background: 'rgba(156, 163, 175, 0.14)' };
    case 'refunded':
      return { label: '↩ REFUNDED', color: '#a78bfa', background: 'rgba(167, 139, 250, 0.16)' };
    default:
      return { label: '● NOT PAID', color: '#f59e0b', background: 'rgba(245, 158, 11, 0.16)' };
  }
}

/** Unpaid card orders more than an hour old are the ones worth chasing. */
function needsAttention(order: Order): boolean {
  return (
    order.paymentStatus === 'unpaid' &&
    order.paymentMethod === 'PAYSTACK' &&
    Date.now() - new Date(order.createdAt).getTime() > 60 * 60 * 1000
  );
}

/** How the order summary names each payment filter: "4 paid orders today". */
const PAYMENT_FILTER_WORDS: Record<PaymentFilter, string> = {
  all: '',
  paid: 'paid',
  unpaid: 'unpaid',
  attention: 'needs-checking',
  failed: 'failed',
  unconfirmed: 'unconfirmed',
  instore: 'in-store'
};

function matchesPaymentFilter(order: Order, filter: PaymentFilter): boolean {
  switch (filter) {
    case 'paid':
      return order.paymentStatus === 'paid';
    case 'unpaid':
      return order.paymentStatus === 'unpaid';
    case 'attention':
      return needsAttention(order);
    case 'failed':
      return order.paymentStatus === 'failed' || order.paymentStatus === 'abandoned';
    case 'unconfirmed':
      return !order.orderNumber;
    case 'instore':
      return order.source === 'admin';
    default:
      return true;
  }
}

function formatChannel(channel?: string): string {
  if (!channel) return '';
  return channel.replace(/_/g, ' ').replace(/\b\w/g, (char) => char.toUpperCase());
}

/**
 * How the money was taken, in plain words. Manual orders introduced values the
 * original three-way check did not know about, and an unlabelled method reads as
 * a bug to whoever is scanning the table.
 */
function paymentMethodLabel(order: Order): string {
  switch (order.paymentMethod) {
    case 'PAYSTACK':
      return `Paystack${order.paymentChannel ? ` · ${formatChannel(order.paymentChannel)}` : ''}`;
    case 'COD':
      return 'Cash on delivery';
    case 'CASH':
      return 'Cash (in person)';
    case 'BANK':
      return 'Bank transfer';
    case 'MOMO':
      return `Mobile money${order.momoNetwork ? ` · ${order.momoNetwork}` : ''}`;
    default:
      return order.paymentMethod || 'Unknown';
  }
}

/** "24 Dec 2026": the day the order was placed, on Ghana time whatever the device clock says. */
const slipDateFormatter = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Accra', day: 'numeric', month: 'short', year: 'numeric' });

function formatSlipDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : slipDateFormatter.format(date);
}

/** Build a self-contained, white, print-ready order slip for a single order. */
function buildOrderSlipHtml(order: Order, origin: string): string {
  // A slip is only as good as its number: an unconfirmed checkout says so plainly.
  const ref = order.orderNumber ? `#${order.orderNumber}` : 'UNCONFIRMED';
  // The slip says when the order was placed. Payment and status are left off: they change after printing.
  const placedOn = formatSlipDate(order.createdAt);
  const logoSrc = `${origin}/assets/icons/redoxlogo.png`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Order ${escapeHtml(ref)} — RedoxDesignx</title>
<style>
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: #f2f2f2; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
    color: #111;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .sheet {
    width: 80mm;
    height: 130mm;
    margin: 12px auto;
    background: #fff;
    padding: 4mm 5mm;
    box-shadow: 0 4px 24px rgba(0,0,0,0.12);
    overflow: hidden;
  }
  .receipt-content { height: 100%; display: flex; flex-direction: column; transform-origin: top left; }
  .receipt-content > * { flex-shrink: 0; }
  .brand {
    text-align: center;
    border-bottom: 2px solid #111;
    padding-bottom: 6px;
  }
  .brand img { height: 32px; width: auto; object-fit: contain; display: block; margin: 0 auto; filter: brightness(0); }
  .brand .name {
    margin-top: 4px;
    font-size: 15px;
    font-weight: 800;
    letter-spacing: 0.05em;
    text-transform: uppercase;
  }
  .gap { margin-top: 8px; }
  .section-title {
    font-size: 11px; font-weight: 800; letter-spacing: 0.1em; text-transform: uppercase;
    color: #222; margin-bottom: 4px;
  }
  .recipient { font-size: 16px; font-weight: 800; margin-bottom: 4px; }
  .field { padding: 3px 0; border-bottom: 1px solid #d4d4d4; }
  .field:last-child { border-bottom: none; }
  .field .l { font-size: 11px; font-weight: 800; letter-spacing: 0.08em; text-transform: uppercase; color: #333; }
  .field .d { font-size: 14px; font-weight: 600; color: #111; margin-top: 2px; word-break: break-word; }
  .stats { display: grid; grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr); gap: 6px; }
  .stat { min-width: 0; border: 1px solid #bdbdbd; border-radius: 5px; padding: 7px; text-align: left; background: #fafafa; }
  .stat .l { font-size: 10px; font-weight: 800; letter-spacing: 0.06em; text-transform: uppercase; color: #333; }
  .stat .d { font-size: 18px; font-weight: 800; line-height: 1.2; margin-top: 4px; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
  .stat.order-id { text-align: right; }
  .stat.order-id .d { font-size: 15px; }
  .total {
    display: flex; justify-content: space-between; align-items: center;
    margin-top: 9px; margin-bottom: 8px; padding: 9px 11px; background: #111; border-radius: 5px;
  }
  .total .k { font-size: 12px; font-weight: 800; letter-spacing: 0.08em; text-transform: uppercase; color: #fff; }
  .total .v { font-size: 24px; font-weight: 800; color: #fff; }
  .foot {
    margin-top: auto; padding-top: 7px; border-top: 1px solid #333;
    text-align: center; font-size: 11px; font-weight: 600; color: #222; line-height: 1.4;
  }
  .foot .thanks { font-weight: 800; color: #111; margin-bottom: 3px; }
  @media print {
    html, body { background: #fff; }
    .sheet { margin: 0; box-shadow: none; }
    @page { size: 80mm 130mm; margin: 0; }
  }
</style>
</head>
<body>
  <div class="sheet">
    <div class="receipt-content">
    <div class="brand">
      <img src="${escapeHtml(logoSrc)}" alt="RedoxDesignx" />
      <div class="name">RedoxDesignx</div>
    </div>

    <div class="gap">
      <div class="section-title">Customer</div>
      <div class="recipient">${escapeHtml(order.customerName)}</div>
      <div class="field">
        <div class="l">${order.deliveryMethod === 'station' || order.deliveryMethod === 'standard' || order.deliveryMethod === 'urgent' ? 'Town' : 'Location'}</div>
        <div class="d">${order.deliveryMethod === 'store-pickup' ? escapeHtml(order.shippingAddress) : `${escapeHtml(order.shippingAddress)}, ${escapeHtml(order.shippingCity)}`}</div>
      </div>
      <div class="field">
        <div class="l">Phone</div>
        <div class="d">${escapeHtml(order.customerPhone)}</div>
      </div>
      ${order.deliveryMethod === 'store-pickup' ? `<div class="field"><div class="l">Delivery</div><div class="d">${escapeHtml(STORE_PICKUP_LABEL)} (customer collects)</div></div>` : ''}
      ${order.deliveryMethod && order.deliveryMethod !== 'none' && order.deliveryMethod !== 'store-pickup' ? `<div class="field"><div class="l">Delivery</div><div class="d">${usesRelay(order.deliveryMethod) ? `${escapeHtml(describeDelivery(order.deliveryMethod, order.deliveryFee || 0, { urgent: order.relay?.urgent }).label)} GH₵${Number(order.deliveryFee || 0).toFixed(2)}${order.relay?.ref ? ` · ${escapeHtml(order.relay.ref)}` : ''}${order.relay?.digital ? ` · ${escapeHtml(order.relay.digital)}` : ''}` : order.deliveryMethod === 'urgent' ? URGENT_STATION_DELIVERY_LABEL : order.deliveryMethod === 'station' ? `${OUTSIDE_ACCRA_STATION_DELIVERY_LABEL} (${formatCurrency(order.deliveryFee || 0)})` : order.deliveryMethod === 'location' ? `${describeDelivery('location', order.deliveryFee || 0).label}${order.deliveryFee ? ` GH₵${Number(order.deliveryFee).toFixed(2)}` : ''}` : `${FREE_STATION_DELIVERY_LABEL} (Mon/Wed/Fri)`}</div></div>` : ''}
      <div class="field">
        <div class="l">Email</div>
        <div class="d">${escapeHtml(order.customerEmail)}</div>
      </div>
    </div>

    <div class="gap">
      <div class="section-title">Order</div>
      <div class="stats">
        <div class="stat">
          <div class="l">Total Amount</div>
          <div class="d">${ghs(order.price)}</div>
        </div>
        <div class="stat order-id">
          <div class="l">Order No.</div>
          <div class="d">${escapeHtml(ref)}</div>
        </div>
      </div>
      <div class="field">
        <div class="l">Date</div>
        <div class="d">${escapeHtml(placedOn)}</div>
      </div>
    </div>

    <div class="total">
      <span class="k">Total Items</span>
      <span class="v">${escapeHtml(order.totalQuantity)}</span>
    </div>

    <div class="foot">
      <div class="thanks">Thank you for shopping with RedoxDesignx.</div>
      <div>${escapeHtml(BRAND_PHONE)}</div>
      <div>${escapeHtml(BRAND_URL)}</div>
    </div>
    </div>
  </div>
</body>
</html>`;
}

export function AdminDashboard({
  isDbConnected: initialDbStatus,
  isCloudinaryConnected: initialCloudinaryStatus,
  initialProducts,
  initialDrops,
  initialCollections,
  initialLookbooks,
  initialWaitlist,
  initialHeroPicks,
  openHomepagePicture = false
}: AdminDashboardProps) {
  const [activeTab, setActiveTab] = useState<'products' | 'drops' | 'collections' | 'lookbooks' | 'waitlist' | 'orders' | 'bot' | 'delivery'>('products');
  const [products, setProducts] = useState<Product[]>(initialProducts);
  const [drops, setDrops] = useState<Drop[]>(initialDrops);
  const [collections, setCollections] = useState<Collection[]>(initialCollections);
  const [lookbooks, setLookbooks] = useState<LookbookIssue[]>(initialLookbooks);
  const [waitlist, setWaitlist] = useState<WaitlistSignup[]>(initialWaitlist);
  const [orders, setOrders] = useState<Order[]>([]);
  const [paymentSummary, setPaymentSummary] = useState<OrderPaymentSummary | null>(null);
  const [paymentFilter, setPaymentFilter] = useState<PaymentFilter>('paid');
  const [expandedOrders, setExpandedOrders] = useState<number[]>([]);
  const [activeOrderId, setActiveOrderId] = useState<number | null>(null);
  const [revenueRange, setRevenueRange] = useState<RevenueRange>('last30');
  const [reportNow, setReportNow] = useState(() => new Date());
  const [ordersLoaded, setOrdersLoaded] = useState(false);
  const [isDbConnected, setIsDbConnected] = useState(initialDbStatus);
  const revenue = useMemo(() => revenueForRange(orders, revenueRange, reportNow), [orders, revenueRange, reportNow]);
  const matchesPayment = useCallback((order: Order) => matchesPaymentFilter(order, paymentFilter), [paymentFilter]);
  /** Dates (Today, Yesterday…) and sort for the order list, on top of the payment filter. */
  const orderView = useOrderView(orders, matchesPayment, reportNow);
  const activeOrder = orders.find((order) => order.id === activeOrderId);

  // Database Initializing State
  const [isInitializing, setIsInitializing] = useState(false);
  const [isRefreshingWaitlist, setIsRefreshingWaitlist] = useState(false);
  const [isRefreshingOrders, setIsRefreshingOrders] = useState(false);
  const [isReconciling, setIsReconciling] = useState(false);
  /** The order whose payment action is in flight, so its row can show progress. */
  const [busyOrderId, setBusyOrderId] = useState<number | null>(null);
  
  // Form Modal States
  const [showCreateOrderModal, setShowCreateOrderModal] = useState(false);
  const [showCleanup, setShowCleanup] = useState(false);
  const [editOrder, setEditOrder] = useState<Order | null>(null);
  const [smsOrder, setSmsOrder] = useState<Order | null>(null);
  /** Newly created order, briefly highlighted in the table so it is easy to find. */
  const [highlightOrderId, setHighlightOrderId] = useState<number | null>(null);
  const [showProductModal, setShowProductModal] = useState(false);
  const [showDropModal, setShowDropModal] = useState(false);
  const [showCollectionModal, setShowCollectionModal] = useState(false);
  const [showLookbookModal, setShowLookbookModal] = useState(false);
  const [detailProduct, setDetailProduct] = useState<Product | null>(null);
  /** Shop-order mode: the product grid is swapped for the drag-to-arrange list. */
  const [isArrangingProducts, setIsArrangingProducts] = useState(false);
  const [isSavingProductOrder, setIsSavingProductOrder] = useState(false);
  /** Homepage mode: the product grid is swapped for the homepage picture chooser. */
  const [isChoosingHomepage, setIsChoosingHomepage] = useState(openHomepagePicture);
  const [isSavingHomepage, setIsSavingHomepage] = useState(false);
  const [heroPicks, setHeroPicks] = useState<HeroPick[]>(initialHeroPicks);
  // The same rule the homepage uses, so the tag always names what it really shows.
  const hero = useMemo(() => resolveHero(visibleProducts(products), heroPicks), [products, heroPicks]);
  const heroProductIds = useMemo(() => new Set(hero.products.map((product) => product.id)), [hero]);

  // Notification State
  const [notification, setNotification] = useState<{ message: string; type: 'success' | 'error' } | null>(null);

  // Cloudinary Upload States
  const [uploadingImageField, setUploadingImageField] = useState<'product' | 'drop' | 'collection' | 'lookbook' | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Product Form State
  const [productForm, setProductForm] = useState({
    id: '',
    slug: '',
    name: '',
    price: '',
    category: '',
    collectionSlug: '',
    collectionName: '',
    badge: '',
    visibility: 'visible' as 'visible' | 'hidden',
    wholesaleEnabled: false,
    wholesaleMinQuantity: '',
    wholesalePrice: '',
    image: '',
    description: '',
    story: '',
    material: '100% compact cotton',
    fit: 'Boxy fit, true to size',
    colors: 'Obsidian Black, Oxide Bone',
    colorImagesStr: '',
    sizes: 'S, M, L, XL, XXL',
    details: '240GSM compact cotton jersey\nBoxy shoulder\nTwin needle hem',
    care: 'Machine wash cold\nHang dry\nIron low'
  });

  // Dynamic Color Variant state
  const [colorVariants, setColorVariants] = useState<AdminColorVariant[]>([]);
  const [activeVariantUploadIndex, setActiveVariantUploadIndex] = useState<number | null>(null);
  const variantFileInputRef = useRef<HTMLInputElement>(null);

  /**
   * A cover photo uploaded on its own, outside any colour variant. Kept apart
   * from `productForm.image` so picking a variant photo as the card image and
   * then changing your mind does not throw the upload away.
   */
  const [standaloneCoverImage, setStandaloneCoverImage] = useState('');

  /** Every photo the admin can put on the shop card: the standalone upload first, then each variant's photos in order. */
  const cardImageOptions = useMemo(
    () => Array.from(new Set([standaloneCoverImage, ...colorVariants.flatMap((variant) => variant.imageUrls)].filter(Boolean))),
    [standaloneCoverImage, colorVariants]
  );

  /**
   * The photo the card will really show. If the chosen one has since been
   * deleted from its variant, fall back to the first photo still there, so a
   * saved card never points at an image that is gone.
   */
  const cardImage = cardImageOptions.includes(productForm.image) ? productForm.image : cardImageOptions[0] || '';

  // Drop Form State
  const [dropForm, setDropForm] = useState({
    slug: '',
    name: '',
    status: 'upcoming' as 'upcoming' | 'archive' | 'live',
    releaseDate: '',
    itemCount: '',
    summary: '',
    image: ''
  });

  // Collection Form State
  const [collectionForm, setCollectionForm] = useState({
    slug: '',
    name: '',
    tagline: '',
    description: '',
    image: '',
    productSlugs: '' // Comma separated, e.g. "oxide-heavyweight-tee, catalyst-heavyweight-hoodie"
  });

  // Lookbook Form State
  const [lookbookForm, setLookbookForm] = useState({
    slug: '',
    title: '',
    season: '',
    dek: '',
    image: '',
    featuredProductSlugs: '' // Comma separated
  });

  // Handle Notifications
  const triggerNotification = (message: string, type: 'success' | 'error') => {
    setNotification({ message, type });
    setTimeout(() => setNotification(null), 5000);
  };

  // Fetch Latest Waitlist Leads
  const refreshWaitlist = async () => {
    setIsRefreshingWaitlist(true);
    try {
      const response = await fetch('/api/admin/waitlist');
      const data = await response.json();
      if (response.ok && Array.isArray(data.waitlist)) {
        setWaitlist(data.waitlist);
        triggerNotification('Waitlist signups synced live from Neon DB!', 'success');
      }
    } catch (err: any) {
      triggerNotification(err.message || 'Failed to sync waitlist signups.', 'error');
    } finally {
      setIsRefreshingWaitlist(false);
    }
  };

  /**
   * Bumped whenever the order list changes here (an action, a manual reload),
   * so an automatic reload that started earlier never puts older data back.
   */
  const ordersChangeSeq = useRef(0);
  const autoSyncInFlight = useRef(false);
  /** Paid order ids in the list on screen; null until the first load. */
  const knownPaidIds = useRef<Set<number> | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<Date | null>(null);
  const [autoSyncFailing, setAutoSyncFailing] = useState(false);

  const applyOrdersResponse = (data: { orders: Order[]; summary?: OrderPaymentSummary | null }) => {
    setOrders(data.orders);
    setPaymentSummary(data.summary || null);
    setReportNow(new Date());
    setOrdersLoaded(true);
    setLastSyncedAt(new Date());
    setAutoSyncFailing(false);
  };

  // Fetch Latest Placed Orders
  const refreshOrders = async (options?: { silent?: boolean }) => {
    ordersChangeSeq.current += 1;
    setIsRefreshingOrders(true);
    try {
      const response = await fetch('/api/admin/orders', { cache: 'no-store' });
      const data = await response.json();
      if (response.ok && Array.isArray(data.orders)) {
        ordersChangeSeq.current += 1;
        applyOrdersResponse(data);
        if (!options?.silent) {
          triggerNotification('Orders are up to date.', 'success');
        }
      } else {
        throw new Error(data?.error || 'Could not load orders.');
      }
    } catch (err: any) {
      triggerNotification(err.message || 'Failed to sync orders.', 'error');
    } finally {
      setIsRefreshingOrders(false);
    }
  };

  /**
   * The automatic reload. Quiet: no spinner and no error pop-ups (the header
   * shows when the server cannot be reached). Every few minutes it also runs
   * the payment check first, so paid orders show up as paid by themselves.
   */
  const autoSyncOrders = async () => {
    if (autoSyncInFlight.current) return;
    autoSyncInFlight.current = true;
    try {
      let lastCheck: number | null = null;
      try {
        const stored = window.localStorage.getItem(PAYMENT_CHECK_STORAGE_KEY);
        lastCheck = stored ? Number(stored) : null;
      } catch {
        // Storage can be blocked; the check then simply runs on this tab's timer.
      }
      if (isPaymentCheckDue(lastCheck, Date.now())) {
        try {
          window.localStorage.setItem(PAYMENT_CHECK_STORAGE_KEY, String(Date.now()));
        } catch {
          // See above.
        }
        // The scheduled upkeep job: asks Paystack about unpaid orders, retries
        // missed texts, marks due orders delivered and books missed riders.
        await fetch('/api/cron/reconcile-payments', { method: 'POST', cache: 'no-store' }).catch(() => null);
      }

      const startedAt = ordersChangeSeq.current;
      const response = await fetch('/api/admin/orders', { cache: 'no-store' });
      const data = await response.json().catch(() => null);
      if (!response.ok || !Array.isArray(data?.orders)) throw new Error('Could not load orders.');
      // Something changed on screen while this was loading; the next reload picks it up.
      if (ordersChangeSeq.current !== startedAt) return;

      const newlyPaid = findNewlyPaidOrders<Order>(knownPaidIds.current, data.orders);
      applyOrdersResponse(data);
      if (newlyPaid.length > 0) {
        setHighlightOrderId(newlyPaid[0].id);
        triggerNotification(describeNewlyPaid(newlyPaid), 'success');
      }
    } catch {
      setAutoSyncFailing(true);
    } finally {
      autoSyncInFlight.current = false;
    }
  };
  const autoSyncRef = useRef(autoSyncOrders);
  useEffect(() => {
    autoSyncRef.current = autoSyncOrders;
  });

  /** Replaces one order in place, keeping the rest of the table untouched. */
  const patchOrder = (updated: Order | undefined, orderId: number) => {
    if (!updated) return;
    ordersChangeSeq.current += 1;
    setOrders((prev) => prev.map((o) => (o.id === orderId ? { ...o, ...updated } : o)));
  };

  const refreshProductInventory = async () => {
    try {
      const response = await fetch('/api/admin/products');
      if (!response.ok) return;
      const data = await response.json();
      if (Array.isArray(data.products)) setProducts(data.products);
    } catch (error) {
      console.error('Could not refresh product inventory:', error);
    }
  };

  const postOrderAction = async (payload: Record<string, unknown>) => {
    const response = await fetch('/api/admin/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'That action failed.');
    return data;
  };

  const handleUpdateOrderStatus = async (orderId: number, status: string) => {
    try {
      const data = await postOrderAction({ action: 'updateStatus', orderId, status });
      patchOrder(data.order, orderId);
      triggerNotification(data.message, data.shippedSmsSent === false ? 'error' : 'success');
    } catch (err: any) {
      triggerNotification(err.message || 'Error updating order status.', 'error');
    }
  };

  /** Re-asks Paystack about one order and writes back whatever it says. */
  const handleVerifyPayment = async (orderId: number) => {
    setBusyOrderId(orderId);
    try {
      const data = await postOrderAction({ action: 'verifyPayment', orderId });
      patchOrder(data.order, orderId);
      await refreshOrders({ silent: true });
      triggerNotification(`${data.order ? orderLabel(data.order) : 'Order'}: ${data.message}`, data.outcome === 'paid' ? 'success' : 'error');
    } catch (err: any) {
      triggerNotification(err.message || 'Could not verify that payment.', 'error');
    } finally {
      setBusyOrderId(null);
    }
  };

  /** Confirms money that arrived outside Paystack — cash, transfer, direct MoMo. */
  const handleMarkPaid = async (order: Order) => {
    const note = window.prompt(
      `Mark ${orderLabel(order)} (GH₵${Number(order.price).toFixed(2)}) as PAID.\n\n` +
        (order.orderNumber ? '' : 'It gets its order number now.\n\n') +
        'Use this only for money received outside Paystack — cash on delivery, a bank transfer, ' +
        'or a direct mobile-money payment.\n\nAdd a short note for the record:',
      'Received directly'
    );
    if (note === null) return;

    setBusyOrderId(order.id);
    try {
      const data = await postOrderAction({
        action: 'markPaid',
        orderId: order.id,
        note,
        channel: 'manual'
      });
      patchOrder(data.order, order.id);
      await refreshOrders({ silent: true });
      await refreshProductInventory();
      triggerNotification(
        `${data.message}${data.smsSent ? ' Customer notified by SMS.' : ''}`,
        'success'
      );
    } catch (err: any) {
      triggerNotification(err.message || 'Could not mark that order as paid.', 'error');
    } finally {
      setBusyOrderId(null);
    }
  };

  const handleMarkUnpaid = async (order: Order) => {
    if (
      !window.confirm(
        `Mark ${orderLabel(order)} as UNPAID again?\n\nThis clears the recorded payment date and amount. ` +
          'Only do this if the order was confirmed by mistake. It keeps its order number.'
      )
    ) {
      return;
    }

    setBusyOrderId(order.id);
    try {
      const data = await postOrderAction({ action: 'markUnpaid', orderId: order.id });
      patchOrder(data.order, order.id);
      await refreshOrders({ silent: true });
      await refreshProductInventory();
      triggerNotification(data.message, 'success');
    } catch (err: any) {
      triggerNotification(err.message || 'Could not revert that order.', 'error');
    } finally {
      setBusyOrderId(null);
    }
  };

  /**
   * Walks every unpaid card order and settles it against Paystack. This is the
   * button that recovers a payment whose customer lost connection before the
   * confirmation could reach us.
   */
  const handleReconcilePayments = async () => {
    setIsReconciling(true);
    try {
      const data = await postOrderAction({ action: 'reconcile', limit: 50 });
      ordersChangeSeq.current += 1;
      if (Array.isArray(data.orders)) setOrders(data.orders);
      if (data.summary) setPaymentSummary(data.summary);
      triggerNotification(data.message, data.reconciliation?.rescued > 0 ? 'success' : 'success');
    } catch (err: any) {
      triggerNotification(err.message || 'Reconciliation failed.', 'error');
    } finally {
      setIsReconciling(false);
    }
  };

  /**
   * Clears one checkout that never became an order. The server asks Paystack
   * once more first: if it was paid after all, it is confirmed instead.
   */
  const handleClearOrder = async (order: Order) => {
    if (!window.confirm(
      `Clear ${orderLabel(order)} from ${order.customerName || 'this customer'} (GH₵${Number(order.price).toFixed(2)})?\n\n` +
        'It was never confirmed, so it has no order number. We check with Paystack once more first: ' +
        'if the money did arrive, the order is confirmed instead of cleared.'
    )) return;

    setBusyOrderId(order.id);
    try {
      const data = await postOrderAction({ action: 'clearUnconfirmed', orderId: order.id });
      applyOrdersResponse(data);
      ordersChangeSeq.current += 1;
      if (activeOrderId === order.id && !data.orders?.some((o: Order) => o.id === order.id)) setActiveOrderId(null);
      triggerNotification(data.message, data.cleanup?.cleared > 0 || data.cleanup?.rescued?.length > 0 ? 'success' : 'error');
    } catch (err: any) {
      triggerNotification(err.message || 'Could not clear that order.', 'error');
    } finally {
      setBusyOrderId(null);
    }
  };

  const handleDeleteOrder = async (order: Order) => {
    const orderId = order.id;
    const isPaid = order.paymentStatus === 'paid';
    const warning = isPaid
      ? `Order ${orderLabel(order)} has been PAID. Deleting it permanently destroys the only record of that payment.\n\nDelete anyway?`
      : `Are you absolutely sure you want to permanently delete order ${orderLabel(order)}?`;
    if (!window.confirm(warning)) return;

    try {
      const response = await fetch(
        `/api/admin/orders?orderId=${orderId}${isPaid ? '&force=true' : ''}`,
        { method: 'DELETE' }
      );
      const data = await response.json();
      if (response.ok) {
        ordersChangeSeq.current += 1;
        setOrders(prev => prev.filter(o => o.id !== orderId));
        if (activeOrderId === orderId) setActiveOrderId(null);
        triggerNotification(`Order ${orderLabel(order)} deleted permanently.`, 'success');
      } else {
        throw new Error(data.error || 'Failed to delete order.');
      }
    } catch (err: any) {
      triggerNotification(err.message || 'Error deleting order.', 'error');
    }
  };

  /**
   * Folds a hand-written order into the table the moment it exists, so the
   * merchant sees it land rather than having to trust that it did.
   */
  const handleOrderCreated = async (result: CreatedOrderResult) => {
    setActiveTab('orders');
    setPaymentFilter(result.order.paymentStatus === 'paid' ? 'paid' : 'unpaid');
    setHighlightOrderId(result.order.id);
    await refreshOrders({ silent: true });
    await refreshProductInventory();

    if (isPhonePayment(result.order.paymentReference) && result.order.paymentStatus !== 'paid') {
      triggerNotification('Payment request saved. The order gets its number once the payment is confirmed.', 'success');
      return;
    }

    triggerNotification(
      result.duplicate
        ? `Order ${orderLabel(result.order)} already existed — it was not created twice.`
        : `Order ${orderLabel(result.order)} created${result.order.status === 'Delivered' ? ' and marked Delivered (collected in person)' : ''}.${result.smsSent ? ' Customer notified by SMS.' : result.order.smsDeferred ? ' SMS saved for later.' : ' SMS not delivered.'}`,
      result.smsSent || result.duplicate || result.order.smsDeferred ? 'success' : 'error'
    );
  };

  /** Sends the confirmation again for an order whose text never arrived. */
  const handleResendSms = async (order: Order) => {
    setBusyOrderId(order.id);
    try {
      const data = await postOrderAction({ action: 'resendSms', orderId: order.id });
      patchOrder(data.order, order.id);
      triggerNotification(data.message, data.smsSent ? 'success' : 'error');
    } catch (err: any) {
      triggerNotification(err.message || 'Could not send that text.', 'error');
    } finally {
      setBusyOrderId(null);
    }
  };

  const handlePrintOrder = (order: Order) => {
    const html = buildOrderSlipHtml(order, window.location.origin);
    const printWindow = window.open('', '_blank', 'width=820,height=1000');
    if (!printWindow) {
      triggerNotification('Please allow pop-ups to print the order slip.', 'error');
      return;
    }
    printWindow.document.open();
    printWindow.document.write(html);
    printWindow.document.close();
    // Wait for the document (including the logo image) to finish loading, so the
    // logo is never missing from the printout.
    printWindow.onload = () => {
      const sheet = printWindow.document.querySelector<HTMLElement>('.sheet');
      const content = printWindow.document.querySelector<HTMLElement>('.receipt-content');
      if (sheet && content) {
        const style = printWindow.getComputedStyle(sheet);
        const availableHeight = sheet.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
        const naturalHeight = content.scrollHeight;
        if (naturalHeight > availableHeight) {
          const scale = availableHeight / naturalHeight;
          content.style.width = `${100 / scale}%`;
          content.style.transform = `scale(${scale})`;
        }
      }
      printWindow.requestAnimationFrame(() => {
        printWindow.focus();
        printWindow.print();
      });
    };
  };

  /**
   * Saves the shop order. `ids[0]` shows first on the homepage, shop and search.
   * Returns whether it stuck, so callers only celebrate a real save.
   */
  const saveProductOrder = async (ids: string[]): Promise<boolean> => {
    const byId = new Map(products.map((product) => [product.id, product]));
    const reordered = [
      ...ids.flatMap((id) => byId.get(id) ?? []),
      ...products.filter((product) => !ids.includes(product.id))
    ];

    if (!isDbConnected) {
      setProducts(reordered);
      return true;
    }

    setIsSavingProductOrder(true);
    try {
      const response = await fetch('/api/admin/products/order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ order: ids })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Could not save the shop order.');
      setProducts(Array.isArray(data.products) ? data.products : reordered);
      return true;
    } catch (err: any) {
      triggerNotification(err.message || 'Could not save the shop order.', 'error');
      return false;
    } finally {
      setIsSavingProductOrder(false);
    }
  };

  const handleSaveArrangedOrder = async (ids: string[]) => {
    if (await saveProductOrder(ids)) {
      setIsArrangingProducts(false);
      triggerNotification(isDbConnected ? 'Shop order saved. The site shows it now.' : 'Sandbox Mode: Shop order updated in-memory.', 'success');
    }
  };

  const handleSaveHomepagePicture = async (picks: HeroPick[]) => {
    if (!isDbConnected) {
      setHeroPicks(picks);
      setIsChoosingHomepage(false);
      triggerNotification('Sandbox Mode: Homepage picture updated in-memory.', 'success');
      return;
    }

    setIsSavingHomepage(true);
    try {
      const response = await fetch('/api/admin/homepage', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hero: picks })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Could not save the homepage picture.');
      setHeroPicks(Array.isArray(data.hero) ? data.hero : picks);
      setIsChoosingHomepage(false);
      triggerNotification(picks.length > 0 ? 'Homepage picture saved. The site shows it now.' : 'Saved. The site chooses the homepage picture now.', 'success');
    } catch (err: any) {
      triggerNotification(err.message || 'Could not save the homepage picture.', 'error');
    } finally {
      setIsSavingHomepage(false);
    }
  };

  const handleMoveProductToFront = async (product: Product) => {
    const ids = moveToFront(products.map((item) => item.id), product.id);
    if (await saveProductOrder(ids)) {
      triggerNotification(`"${product.name}" now shows first in the shop.`, 'success');
    }
  };

  const handleDeleteProduct = async (product: Product) => {
    if (!window.confirm(`Permanently delete "${product.name}" from the product catalog?`)) return;

    if (!isDbConnected) {
      setProducts((prev) => prev.filter((item) => item.id !== product.id));
      triggerNotification('Sandbox Mode: Product deleted from the local catalog.', 'success');
      return;
    }

    try {
      const response = await fetch(`/api/admin/products?productId=${encodeURIComponent(product.id)}`, {
        method: 'DELETE'
      });
      const data = await response.json();

      if (response.ok) {
        setProducts((prev) => prev.filter((item) => item.id !== product.id));
        triggerNotification('Product deleted successfully from Neon database.', 'success');
      } else {
        throw new Error(data.error || 'Failed to delete product.');
      }
    } catch (err: any) {
      triggerNotification(err.message || 'Error deleting product.', 'error');
    }
  };

  // Load orders when the dashboard opens.
  useEffect(() => {
    refreshOrders({ silent: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Remember which orders were already paid, so the automatic reload only
  // announces payments that are new to the admin.
  useEffect(() => {
    if (ordersLoaded) knownPaidIds.current = paidOrderIds(orders);
  }, [orders, ordersLoaded]);

  // Keep orders up to date with no button press: reload on a timer while the
  // panel is on screen, and at once when the admin comes back to the tab or
  // the connection returns. A hidden tab does not reload.
  useEffect(() => {
    let lastRun = Date.now();
    const run = () => {
      if (document.visibilityState !== 'visible') return;
      lastRun = Date.now();
      void autoSyncRef.current();
    };
    const timer = window.setInterval(run, ORDER_POLL_MS);
    const onReturn = () => {
      if (Date.now() - lastRun >= RESYNC_ON_RETURN_MS) run();
    };
    document.addEventListener('visibilitychange', onReturn);
    window.addEventListener('focus', onReturn);
    window.addEventListener('online', run);
    // The first payment check after opening the panel, once the list is loaded.
    const firstCheck = window.setTimeout(run, 4_000);
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(firstCheck);
      document.removeEventListener('visibilitychange', onReturn);
      window.removeEventListener('focus', onReturn);
      window.removeEventListener('online', run);
    };
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => setReportNow(new Date()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  // When an order's 24 hours run out while the panel is open, reload so it
  // shows as Delivered without the merchant pressing anything. Spaced two
  // minutes apart, so a phone clock that runs ahead cannot cause a reload loop.
  const lastDueDeliveryRefresh = useRef(0);
  useEffect(() => {
    if (!ordersLoaded || !orders.some((order) => isAutoDeliveryDue(order, reportNow))) return;
    if (Date.now() - lastDueDeliveryRefresh.current < 120_000) return;
    lastDueDeliveryRefresh.current = Date.now();
    void refreshOrders({ silent: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orders, ordersLoaded, reportNow]);

  // The green flash on a freshly created order is a "here it is" cue, not a
  // permanent state — leave it up and the table slowly fills with them.
  useEffect(() => {
    if (highlightOrderId === null) return;
    const timer = setTimeout(() => setHighlightOrderId(null), 6000);
    return () => clearTimeout(timer);
  }, [highlightOrderId]);

  // Initialize and Seed Database
  const handleInitDb = async () => {
    setIsInitializing(true);
    try {
      const response = await fetch('/api/admin/init-db', { method: 'POST' });
      const data = await response.json();
      
      if (response.ok) {
        setIsDbConnected(true);
        triggerNotification(data.message || 'Database tables set up and seeded successfully!', 'success');
        
        // Refresh products and drops
        const prodRes = await fetch('/api/admin/products');
        if (prodRes.ok) {
          const freshData = await prodRes.json();
          if (Array.isArray(freshData.products)) setProducts(freshData.products);
        }
        
        const dropRes = await fetch('/api/admin/drops');
        if (dropRes.ok) {
          const freshData = await dropRes.json();
          if (Array.isArray(freshData.drops)) setDrops(freshData.drops);
        }

        const collRes = await fetch('/api/admin/collections');
        if (collRes.ok) {
          const freshData = await collRes.json();
          if (Array.isArray(freshData.collections)) setCollections(freshData.collections);
        }

        const lookRes = await fetch('/api/admin/lookbooks');
        if (lookRes.ok) {
          const freshData = await lookRes.json();
          if (Array.isArray(freshData.lookbooks)) setLookbooks(freshData.lookbooks);
        }
      } else {
        triggerNotification(data.error || 'Failed to initialize database.', 'error');
      }
    } catch (err: any) {
      triggerNotification(err.message || 'An unexpected error occurred.', 'error');
    } finally {
      setIsInitializing(false);
    }
  };

  // Cloudinary File Upload handler
  const handleFileUpload = async (
    event: React.ChangeEvent<HTMLInputElement>, 
    targetField: 'product' | 'drop' | 'collection' | 'lookbook'
  ) => {
    const file = event.target.files?.[0];
    if (!file) return;

    setUploadingImageField(targetField);
    const formData = new FormData();
    formData.append('file', file);

    try {
      const response = await fetch('/api/admin/upload', {
        method: 'POST',
        body: formData
      });
      const data = await response.json();

      if (response.ok && data.url) {
        if (targetField === 'product') {
          setProductForm((prev) => ({ ...prev, image: data.url }));
          setStandaloneCoverImage(data.url);
        } else if (targetField === 'drop') {
          setDropForm((prev) => ({ ...prev, image: data.url }));
        } else if (targetField === 'collection') {
          setCollectionForm((prev) => ({ ...prev, image: data.url }));
        } else if (targetField === 'lookbook') {
          setLookbookForm((prev) => ({ ...prev, image: data.url }));
        }
        triggerNotification('Image uploaded successfully to Cloudinary!', 'success');
      } else {
        // Fallback: Read file locally as Base64 to preserve their EXACT selected file!
        const reader = new FileReader();
        reader.onloadend = () => {
          const base64data = reader.result as string;
          if (targetField === 'product') {
            setProductForm((prev) => ({ ...prev, image: base64data }));
            setStandaloneCoverImage(base64data);
          } else if (targetField === 'drop') {
            setDropForm((prev) => ({ ...prev, image: base64data }));
          } else if (targetField === 'collection') {
            setCollectionForm((prev) => ({ ...prev, image: base64data }));
          } else if (targetField === 'lookbook') {
            setLookbookForm((prev) => ({ ...prev, image: base64data }));
          }
          triggerNotification('Loaded your exact selected image locally!', 'success');
        };
        reader.readAsDataURL(file);
      }
    } catch (err: any) {
      // Direct local file backup reader
      const reader = new FileReader();
      reader.onloadend = () => {
        const base64data = reader.result as string;
        if (targetField === 'product') {
          setProductForm((prev) => ({ ...prev, image: base64data }));
          setStandaloneCoverImage(base64data);
        } else if (targetField === 'drop') {
          setDropForm((prev) => ({ ...prev, image: base64data }));
        } else if (targetField === 'collection') {
          setCollectionForm((prev) => ({ ...prev, image: base64data }));
        } else if (targetField === 'lookbook') {
          setLookbookForm((prev) => ({ ...prev, image: base64data }));
        }
        triggerNotification('Loaded your exact selected image locally!', 'success');
      };
      reader.readAsDataURL(file);
    } finally {
      setUploadingImageField(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  // Cloudinary Variant Image Upload handler
  const handleVariantFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file || activeVariantUploadIndex === null) return;

    triggerNotification('Uploading variant image...', 'success');
    const formData = new FormData();
    formData.append('file', file);

    const uploadIndex = activeVariantUploadIndex;

    try {
      const response = await fetch('/api/admin/upload', {
        method: 'POST',
        body: formData
      });
      const data = await response.json();

      if (response.ok && data.url) {
        setColorVariants(prev => {
          const next = [...prev];
          next[uploadIndex] = {
            ...next[uploadIndex],
            imageUrls: [...next[uploadIndex].imageUrls, data.url]
          };
          return next;
        });
        triggerNotification('Variant image uploaded successfully!', 'success');
      } else {
        const reader = new FileReader();
        reader.onloadend = () => {
          const base64data = reader.result as string;
          setColorVariants(prev => {
            const next = [...prev];
            next[uploadIndex] = {
              ...next[uploadIndex],
              imageUrls: [...next[uploadIndex].imageUrls, base64data]
            };
            return next;
          });
          triggerNotification('Loaded your exact variant image locally!', 'success');
        };
        reader.readAsDataURL(file);
      }
    } catch (err: any) {
      const reader = new FileReader();
      reader.onloadend = () => {
        const base64data = reader.result as string;
        setColorVariants(prev => {
          const next = [...prev];
          next[uploadIndex] = {
            ...next[uploadIndex],
            imageUrls: [...next[uploadIndex].imageUrls, base64data]
          };
          return next;
        });
        triggerNotification('Loaded your exact variant image locally!', 'success');
      };
      reader.readAsDataURL(file);
    } finally {
      setActiveVariantUploadIndex(null);
      if (variantFileInputRef.current) variantFileInputRef.current.value = '';
    }
  };

  const updateColorVariant = (index: number, patch: Partial<AdminColorVariant>) => {
    setColorVariants((prev) => {
      const next = [...prev];
      next[index] = { ...next[index], ...patch };
      return next;
    });
  };

  const updateVariantSize = (variantIndex: number, sizeIndex: number, patch: Partial<AdminSizeStock>) => {
    setColorVariants((prev) => {
      const next = [...prev];
      const sizes = [...next[variantIndex].sizes];
      sizes[sizeIndex] = { ...sizes[sizeIndex], ...patch };
      next[variantIndex] = { ...next[variantIndex], sizes };
      return next;
    });
  };

  const addSizeToVariant = (variantIndex: number) => {
    setColorVariants((prev) => {
      const next = [...prev];
      next[variantIndex] = {
        ...next[variantIndex],
        sizes: [
          ...next[variantIndex].sizes,
          { size: '', stockStatus: 'in_stock', stockQuantity: '' }
        ]
      };
      return next;
    });
  };

  // Save Product to Neon DB
  const handleProductSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    
    // Auto-generate slug and ID if empty
    const finalId = productForm.id || 'prod-' + Math.random().toString(36).substring(2, 8);
    const finalSlug = productForm.slug || slugify(productForm.name);

    // Build color lists and images from visual colorVariants
    const finalColors = colorVariants.map(v => v.colorName.trim()).filter(Boolean);
    const finalColorImages: Record<string, string[]> = {};
    colorVariants.forEach(v => {
      if (v.colorName.trim()) {
        finalColorImages[v.colorName.trim()] = v.imageUrls.filter(Boolean);
      }
    });

    const colorHexMap: Record<string, string> = {
      'Obsidian Black': '#090909',
      'Oxide Bone': '#f5f3ee',
      'Signal Red': '#d72638',
      'Graphite': '#2b2c2d'
    };

    const finalColorHex: Record<string, string> = {};
    finalColors.forEach((color) => {
      finalColorHex[color] = colorHexMap[color] || '#555555';
    });

    if (finalColors.length === 0) {
      triggerNotification('Add at least one color/product variant before saving.', 'error');
      return;
    }

    const finalVariants = colorVariants.flatMap((variant) => {
      const color = variant.colorName.trim();
      if (!color) return [];

      return variant.sizes
        .map((sizeRow) => {
          const size = sizeRow.size.trim();
          if (!size) return null;

          if (sizeRow.stockStatus === 'out_of_stock') {
            return {
              id: `${finalId}-${slugify(color)}-${slugify(size)}`,
              size,
              color,
              inventory: 0,
              stockStatus: 'out_of_stock' as const,
              sku: `RD-${finalId.toUpperCase()}-${slugify(color).toUpperCase()}-${size.toUpperCase()}`
            };
          }

          const rawStock = Number(sizeRow.stockQuantity);
          const hasQuantity =
            sizeRow.stockQuantity.trim() !== '' && Number.isFinite(rawStock);
          const parsedStock = hasQuantity ? Math.max(0, Math.floor(rawStock)) : null;
          const stockStatus: AdminStockStatus =
            parsedStock === 0 ? 'out_of_stock' : 'in_stock';

          return {
            id: `${finalId}-${slugify(color)}-${slugify(size)}`,
            size,
            color,
            inventory: stockStatus === 'out_of_stock' ? 0 : parsedStock,
            stockStatus,
            sku: `RD-${finalId.toUpperCase()}-${slugify(color).toUpperCase()}-${size.toUpperCase()}`
          };
        })
        .filter((variant): variant is NonNullable<typeof variant> => Boolean(variant));
    });

    if (finalVariants.length === 0) {
      triggerNotification('Add at least one available size to a color variant before saving.', 'error');
      return;
    }

    const payload: Product = {
      ...productForm,
      id: finalId,
      slug: finalSlug,
      price: Number(productForm.price),
      colors: finalColors,
      colorHex: finalColorHex,
      variants: finalVariants,
      colorImages: finalColorImages,
      details: productForm.details.split('\n').filter(Boolean),
      care: productForm.care.split('\n').filter(Boolean),
      badge: (productForm.badge || undefined) as Product['badge'],
      visibility: productForm.visibility,
      wholesale: productForm.wholesaleEnabled
        ? {
            minQuantity: Number(productForm.wholesaleMinQuantity),
            unitPrice: Number(productForm.wholesalePrice)
          }
        : null,
      image: cardImage,
      secondaryImage: finalColorImages[finalColors[0]]?.[0] || cardImage,
      imageAlt: productForm.name,
      rating: 4.8,
      reviewCount: 24
    };

    if (!isDbConnected) {
      setProducts((prev) => {
        const index = prev.findIndex((p) => p.id === payload.id);
        if (index > -1) {
          const next = [...prev];
          next[index] = payload;
          return next;
        }
        return [payload, ...prev];
      });
      triggerNotification('Sandbox Mode: Saved product successfully in-memory!', 'success');
      setShowProductModal(false);
      return;
    }

    try {
      const response = await fetch('/api/admin/products', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await response.json();

      if (response.ok) {
        triggerNotification('Product saved successfully to Neon database!', 'success');
        
        const savedProduct = data.product || payload;
        setProducts((prev) => {
          const index = prev.findIndex((p) => (payload.id && p.id === payload.id) || (payload.slug && p.slug === payload.slug));
          if (index > -1) {
            const next = [...prev];
            next[index] = savedProduct;
            return next;
          }
          return [savedProduct, ...prev];
        });
        
        setShowProductModal(false);
      } else {
        triggerNotification(data.error || 'Failed to save product.', 'error');
      }
    } catch (err: any) {
      triggerNotification(err.message || 'An unexpected error occurred.', 'error');
    }
  };

  // Save Drop to Neon DB
  const handleDropSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    const finalSlug = dropForm.slug || dropForm.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');

    const payload = {
      ...dropForm,
      slug: finalSlug,
      itemCount: Number(dropForm.itemCount) || 0
    };

    if (!isDbConnected) {
      setDrops((prev) => {
        const index = prev.findIndex((d) => d.slug === payload.slug);
        if (index > -1) {
          const next = [...prev];
          next[index] = payload;
          return next;
        }
        return [payload, ...prev];
      });
      triggerNotification('Sandbox Mode: Saved Apparel Drop successfully in-memory!', 'success');
      setShowDropModal(false);
      return;
    }

    try {
      const response = await fetch('/api/admin/drops', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await response.json();

      if (response.ok) {
        triggerNotification('Apparel Drop saved successfully to Neon database!', 'success');
        
        setDrops((prev) => {
          const index = prev.findIndex((d) => d.slug === payload.slug);
          if (index > -1) {
            const next = [...prev];
            next[index] = data.drop;
            return next;
          }
          return [data.drop, ...prev];
        });

        setShowDropModal(false);
      } else {
        triggerNotification(data.error || 'Failed to save apparel drop.', 'error');
      }
    } catch (err: any) {
      triggerNotification(err.message || 'An unexpected error occurred.', 'error');
    }
  };

  // Save Collection to Neon DB
  const handleCollectionSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    const finalSlug = collectionForm.slug || collectionForm.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
    const parsedProductSlugs = collectionForm.productSlugs
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const payload = {
      ...collectionForm,
      slug: finalSlug,
      productSlugs: parsedProductSlugs
    };

    if (!isDbConnected) {
      setCollections((prev) => {
        const index = prev.findIndex((c) => c.slug === payload.slug);
        if (index > -1) {
          const next = [...prev];
          next[index] = payload;
          return next;
        }
        return [payload, ...prev];
      });
      triggerNotification('Sandbox Mode: Saved Collection successfully in-memory!', 'success');
      setShowCollectionModal(false);
      return;
    }

    try {
      const response = await fetch('/api/admin/collections', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await response.json();

      if (response.ok) {
        triggerNotification('Collection saved successfully to Neon database!', 'success');

        setCollections((prev) => {
          const index = prev.findIndex((c) => c.slug === payload.slug);
          if (index > -1) {
            const next = [...prev];
            next[index] = data.collection;
            return next;
          }
          return [data.collection, ...prev];
        });

        setShowCollectionModal(false);
      } else {
        triggerNotification(data.error || 'Failed to save collection.', 'error');
      }
    } catch (err: any) {
      triggerNotification(err.message || 'An unexpected error occurred.', 'error');
    }
  };

  // Save Lookbook to Neon DB
  const handleLookbookSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    const finalSlug = lookbookForm.slug || lookbookForm.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
    const parsedProductSlugs = lookbookForm.featuredProductSlugs
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const payload = {
      ...lookbookForm,
      slug: finalSlug,
      featuredProductSlugs: parsedProductSlugs
    };

    if (!isDbConnected) {
      setLookbooks((prev) => {
        const index = prev.findIndex((l) => l.slug === payload.slug);
        if (index > -1) {
          const next = [...prev];
          next[index] = payload;
          return next;
        }
        return [payload, ...prev];
      });
      triggerNotification('Sandbox Mode: Saved Lookbook campaign successfully in-memory!', 'success');
      setShowLookbookModal(false);
      return;
    }

    try {
      const response = await fetch('/api/admin/lookbooks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await response.json();

      if (response.ok) {
        triggerNotification('Lookbook campaign saved successfully to Neon database!', 'success');

        setLookbooks((prev) => {
          const index = prev.findIndex((l) => l.slug === payload.slug);
          if (index > -1) {
            const next = [...prev];
            next[index] = data.lookbook;
            return next;
          }
          return [data.lookbook, ...prev];
        });

        setShowLookbookModal(false);
      } else {
        triggerNotification(data.error || 'Failed to save lookbook campaign.', 'error');
      }
    } catch (err: any) {
      triggerNotification(err.message || 'An unexpected error occurred.', 'error');
    }
  };

  // Pre-fill Product Form for Editing
  const openEditProduct = (p: Product) => {
    const safeVariants = Array.isArray(p.variants) ? p.variants : [];
    const safeColors: string[] = Array.isArray(p.colors) && p.colors.length > 0
      ? p.colors
      : typeof (p as any).colors === 'string'
      ? (p as any).colors.split(',').map((s: string) => s.trim()).filter(Boolean)
      : safeVariants.length > 0
      ? Array.from(new Set(safeVariants.map((v) => v.color).filter(Boolean)))
      : ['Obsidian Black'];

    const safeDetails: string[] = Array.isArray(p.details)
      ? p.details
      : typeof (p as any).details === 'string'
      ? [(p as any).details]
      : [];

    const safeCare: string[] = Array.isArray(p.care)
      ? p.care
      : typeof (p as any).care === 'string'
      ? [(p as any).care]
      : [];

    const safeSizes = Array.from(new Set(safeVariants.map((v) => v.size).filter(Boolean))).join(', ') || 'S, M, L, XL, XXL';

    const safeColorImages = (p.colorImages && typeof p.colorImages === 'object') ? p.colorImages : {};
    const colorImagesStr = Object.entries(safeColorImages)
      .map(([color, urls]) => {
        const urlsArr = Array.isArray(urls) ? urls : typeof urls === 'string' ? [urls] : [];
        return `${color}: ${urlsArr.join(', ')}`;
      })
      .filter(Boolean)
      .join('\n');

    setProductForm({
      id: p.id || '',
      slug: p.slug || '',
      name: p.name || '',
      price: p.price != null ? String(p.price) : '0',
      category: p.category || '',
      collectionSlug: p.collectionSlug || '',
      collectionName: p.collectionName || '',
      badge: p.badge || '',
      visibility: p.visibility === 'hidden' ? 'hidden' : 'visible',
      wholesaleEnabled: Boolean(p.wholesale),
      wholesaleMinQuantity: p.wholesale ? String(p.wholesale.minQuantity) : '',
      wholesalePrice: p.wholesale ? String(p.wholesale.unitPrice) : '',
      image: p.image || '',
      description: p.description || '',
      story: p.story || '',
      material: p.material || '',
      fit: p.fit || '',
      colors: safeColors.join(', '),
      colorImagesStr,
      sizes: safeSizes,
      details: safeDetails.join('\n'),
      care: safeCare.join('\n')
    });

    const parsedSizes = safeSizes.split(',').map((s) => s.trim()).filter(Boolean);

    const variantsList = safeColors.map((color: string) => {
      const sizeRows = safeVariants
        .filter((variant) => variant && variant.color === color)
        .map((variant) => ({
          size: variant.size || '',
          stockStatus: (variant.stockStatus === 'out_of_stock' || variant.inventory === 0
            ? 'out_of_stock'
            : 'in_stock') as AdminStockStatus,
          stockQuantity:
            typeof variant.inventory === 'number' && Number.isFinite(variant.inventory) && variant.inventory > 0
              ? String(variant.inventory)
              : ''
        }));

      const rawUrls = safeColorImages[color];
      const imageUrls = Array.isArray(rawUrls) ? rawUrls : typeof rawUrls === 'string' && rawUrls ? [rawUrls] : [];

      return {
        colorName: color,
        imageUrls,
        sizes: sizeRows.length > 0 ? sizeRows : createSizeRows(parsedSizes.length ? parsedSizes : undefined)
      };
    });

    const loadedVariants =
      variantsList.length > 0
        ? variantsList
        : [{ colorName: safeColors[0] || 'Obsidian Black', imageUrls: p.image ? [p.image] : [], sizes: createSizeRows() }];
    setColorVariants(loadedVariants);

    // A cover that is not one of the variant photos was uploaded on its own: keep it selectable.
    const coverIsVariantPhoto = loadedVariants.some((variant) => variant.imageUrls.includes(p.image));
    setStandaloneCoverImage(p.image && !coverIsVariantPhoto ? p.image : '');

    setShowProductModal(true);
  };

  // Pre-fill Drop Form for Editing
  const openEditDrop = (d: Drop) => {
    setDropForm({
      slug: d.slug,
      name: d.name,
      status: d.status,
      releaseDate: d.releaseDate.substring(0, 16),
      itemCount: String(d.itemCount),
      summary: d.summary,
      image: d.image
    });
    setShowDropModal(true);
  };

  // Pre-fill Collection Form for Editing
  const openEditCollection = (c: Collection) => {
    setCollectionForm({
      slug: c.slug,
      name: c.name,
      tagline: c.tagline,
      description: c.description,
      image: c.image,
      productSlugs: c.productSlugs.join(', ')
    });
    setShowCollectionModal(true);
  };

  // Pre-fill Lookbook Form for Editing
  const openEditLookbook = (l: LookbookIssue) => {
    setLookbookForm({
      slug: l.slug,
      title: l.title,
      season: l.season,
      dek: l.dek,
      image: l.image,
      featuredProductSlugs: l.featuredProductSlugs.join(', ')
    });
    setShowLookbookModal(true);
  };

  const handleLogout = async () => {
    try {
      const response = await fetch('/api/admin/logout', {
        method: 'POST'
      });
      if (response.ok) {
        window.location.reload();
      }
    } catch (err) {
      console.error('Logout error:', err);
    }
  };

  /** A blank product editor with the house defaults filled in. */
  const openNewProduct = () => {
    setProductForm({
      id: '',
      slug: '',
      name: '',
      price: '',
      category: '',
      collectionSlug: '',
      collectionName: '',
      badge: '',
      visibility: 'visible',
      wholesaleEnabled: false,
      wholesaleMinQuantity: '',
      wholesalePrice: '',
      image: '',
      description: '',
      story: '',
      material: '100% compact cotton',
      fit: 'Boxy fit, true to size',
      colors: 'Obsidian Black, Oxide Bone',
      colorImagesStr: '',
      sizes: 'S, M, L, XL, XXL',
      details: '240GSM compact cotton jersey\nBoxy shoulder\nTwin needle hem',
      care: 'Machine wash cold\nHang dry\nIron low'
    });
    setColorVariants([
      { colorName: 'Obsidian Black', imageUrls: [], sizes: createSizeRows() },
      { colorName: 'Oxide Bone', imageUrls: [], sizes: createSizeRows() }
    ]);
    setStandaloneCoverImage('');
    setShowProductModal(true);
  };

  // ── Admin navigation & search ─────────────────────────────────
  // "Overview" is lit until the sections (Products / Orders / Delivery) reach
  // the upper part of the screen, however tall the banners above them get.
  const [overviewInView, setOverviewInView] = useState(true);
  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      const sections = document.getElementById('admin-sections');
      if (sections) setOverviewInView(sections.getBoundingClientRect().top > window.innerHeight * 0.45);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, []);
  const activeSection: AdminSection = overviewInView
    ? 'overview'
    : activeTab === 'orders' || activeTab === 'bot' || activeTab === 'delivery' ? activeTab : 'products';

  const scrollToId = (id: string, block: ScrollLogicalPosition = 'start') => {
    // Wait a frame so a freshly switched tab has rendered.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block }))
    );
  };

  const goToSection = (section: AdminSection) => {
    if (section === 'overview') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    setActiveTab(section);
    if (section === 'orders') void refreshOrders({ silent: true });
    scrollToId('admin-sections');
  };

  /** Takes the admin to one order: right tab, filter that shows it, row lit up. */
  const goToOrder = (order: Order) => {
    setActiveTab('orders');
    if (!matchesPaymentFilter(order, paymentFilter)) setPaymentFilter('all');
    if (!orderView.includes(order)) orderView.showEverything();
    setActiveOrderId(order.id);
    setHighlightOrderId(order.id);
    scrollToId(`order-row-${order.id}`, 'center');
  };

  const goToProducts = (then: () => void) => {
    setIsArrangingProducts(false);
    setIsChoosingHomepage(false);
    setActiveTab('products');
    then();
    scrollToId('admin-sections');
  };

  const isAttentionOrder = useCallback((order: Order) => needsAttention(order), []);

  const adminCommands: AdminCommand[] = [
    { id: 'new-order', label: 'New order', hint: 'Record an in-person sale', keywords: 'sale create add in-store walk-in', run: () => setShowCreateOrderModal(true) },
    { id: 'new-product', label: 'Create product', hint: 'Add a new item to the catalog', keywords: 'add new item upload', run: openNewProduct },
    { id: 'cleanup', label: 'Clean up unconfirmed orders', hint: 'Clear failed, abandoned and unpaid checkouts', keywords: 'delete clear failed abandoned unpaid junk tidy', run: () => { setActiveTab('orders'); setShowCleanup(true); } },
    { id: 'verify', label: 'Verify pending payments', hint: 'Check every unpaid order with Paystack', keywords: 'paystack reconcile confirm unpaid momo card', run: () => { setActiveTab('orders'); void handleReconcilePayments(); } },
    { id: 'sync', label: 'Sync orders', hint: 'Reload the latest orders', keywords: 'refresh reload', run: () => { setActiveTab('orders'); void refreshOrders(); scrollToId('admin-sections'); } },
    { id: 'needs-checking', label: 'Show orders needing checking', hint: 'Unpaid card orders over an hour old', keywords: 'attention problem stuck', run: () => { setPaymentFilter('attention'); goToSection('orders'); } },
    { id: 'unpaid', label: 'Show unpaid orders', keywords: 'outstanding awaiting owed', run: () => { setPaymentFilter('unpaid'); goToSection('orders'); } },
    { id: 'homepage', label: 'Change homepage picture', hint: 'Pick the hero at the top of the site', keywords: 'hero banner featured', run: () => goToProducts(() => setIsChoosingHomepage(true)) },
    { id: 'arrange', label: 'Arrange shop order', hint: 'Choose which products show first', keywords: 'sort reorder position first', run: () => goToProducts(() => setIsArrangingProducts(true)) },
    { id: 'store', label: 'Open the storefront', hint: 'In a new tab', keywords: 'site website shop live view', run: () => window.open('/', '_blank', 'noopener') },
    { id: 'sign-out', label: 'Sign out', keywords: 'logout log out exit', run: () => void handleLogout() }
  ];

  return (
    <div className={styles.adminContainer}>
      <AdminNavbar
        activeSection={activeSection}
        commands={adminCommands}
        isAttention={isAttentionOrder}
        onNewOrder={() => setShowCreateOrderModal(true)}
        onOpenOrder={goToOrder}
        onOpenProduct={openEditProduct}
        onSection={goToSection}
        onSignOut={handleLogout}
        orders={orders}
        products={products}
      />

      <header className={styles.adminHeader}>
        <div>
          <p className={styles.adminSubtitle}>Management Console</p>
          <h1 className={styles.adminTitle}>REDOXDESIGNX Admin</h1>
        </div>
      </header>

      <AdminInstallBanner />

      {notification && (
        <div className={`${styles.notification} ${notification.type === 'success' ? styles.notificationSuccess : styles.notificationError}`} role={notification.type === 'error' ? 'alert' : 'status'}>
          <span className={styles.dot}></span>
          <p>{notification.message}</p>
        </div>
      )}

      {/* Integration Status Indicator Panel */}
      <details className={styles.statusCard} open={!isDbConnected || !initialCloudinaryStatus}>
        <summary className={styles.statusTitle}>System connections <span>{isDbConnected && initialCloudinaryStatus ? 'Ready' : 'Check setup'}</span></summary>
        <div className={styles.statusGrid}>
          {/* Neon DB Status */}
          <div className={styles.statusItem}>
            <span className={styles.statusLabel}>Neon Postgres DB Connection</span>
            <div className={`${styles.statusBadge} ${isDbConnected ? styles.statusBadgeConnected : styles.statusBadgeMissing}`}>
              <span className={styles.dot}></span>
              {isDbConnected ? 'Connected' : 'Missing URL'}
            </div>
          </div>
          
          {/* Cloudinary Status */}
          <div className={styles.statusItem}>
            <span className={styles.statusLabel}>Cloudinary Image Hosting</span>
            <div className={`${styles.statusBadge} ${initialCloudinaryStatus ? styles.statusBadgeConnected : styles.statusBadgeMissing}`}>
              <span className={styles.dot}></span>
              {initialCloudinaryStatus ? 'Ready' : 'Missing Credentials'}
            </div>
          </div>
        </div>

        {!isDbConnected && (
          <div style={{ marginTop: 'var(--space-5)', borderTop: '1px solid rgba(255,255,255,0.05)', paddingTop: 'var(--space-4)' }}>
            <p style={{ color: '#aaa', fontSize: '0.85rem', margin: '0 0 var(--space-3) 0', lineHeight: '1.4' }}>
              <strong>Setup Needed:</strong> Paste your Neon Postgres connection string as <code>DATABASE_URL</code> in your local <code>.env</code> file. Once configured, click the Setup button to automatically initialize your database tables and seed the apparel catalog live!
            </p>
            <button 
              className={styles.initButton} 
              onClick={handleInitDb}
              disabled={isInitializing}
            >
              {isInitializing ? 'Initializing Tables...' : 'Initialize & Seed Database Now'}
            </button>
          </div>
        )}
        {isDbConnected && (
          <div className={styles.connectionActions}>
            <button className={styles.initButton} disabled={isInitializing} onClick={handleInitDb} type="button">
              {isInitializing ? 'Re-seeding...' : 'Reset & Seed DB'}
            </button>
          </div>
        )}
      </details>

      {/* Hidden file input for Cloudinary upload */}
      <input 
        type="file" 
        ref={fileInputRef}
        style={{ display: 'none' }}
        accept="image/*"
        onChange={(e) => {
          const field = uploadingImageField;
          if (field) handleFileUpload(e, field);
        }}
      />

      {/* Hidden file input for variant uploads */}
      <input 
        type="file" 
        ref={variantFileInputRef}
        style={{ display: 'none' }}
        accept="image/*"
        onChange={handleVariantFileUpload}
      />

      {/* ── Quick-glance Dashboard ─────────────────────────────────── */}
      <section className={styles.overview} aria-label="Dashboard overview" id="admin-overview">
        <p className={styles.overviewHeading}>Overview</p>
        <div className={styles.metricGrid}>
          {/* Revenue confirmed in the selected Ghana-time period. */}
          <div style={{ background: '#0a0a0a', border: '1px solid rgba(16,185,129,0.2)', borderRadius: '7px', padding: '12px 14px' }}>
            <label className={styles.revenueLabel} htmlFor="revenue-range">Revenue</label>
            <select className={styles.revenueSelect} id="revenue-range" onChange={(event) => setRevenueRange(event.target.value as RevenueRange)} value={revenueRange}>
              <option value="allTime">All time</option>
              <option value="today">Today</option>
              <option value="week">This week</option>
              <option value="last30">Last 30 days</option>
              <option value="lastMonth">Last month</option>
            </select>
            <div style={{ fontSize: '1.35rem', fontWeight: 800, fontFamily: 'monospace', color: '#10b981', lineHeight: 1 }}>
              {ordersLoaded ? formatCurrency(revenue.amount) : '—'}
            </div>
            <div className={styles.metricNote}>{ordersLoaded ? `${revenue.count} paid order${revenue.count === 1 ? '' : 's'} · Ghana time` : 'Loading orders…'}</div>
          </div>

          {/* Pending value */}
          <div style={{ background: '#0a0a0a', border: '1px solid rgba(245,158,11,0.2)', borderRadius: '7px', padding: '12px 14px' }}>
            <div style={{ fontSize: '0.6rem', fontFamily: 'monospace', letterSpacing: '0.12em', textTransform: 'uppercase', color: '#555', marginBottom: '6px' }}>Outstanding</div>
            <div style={{ fontSize: '1.35rem', fontWeight: 800, fontFamily: 'monospace', color: '#f59e0b', lineHeight: 1 }}>
              GH₵{orders.filter(o => o.paymentStatus === 'unpaid').reduce((s, o) => s + o.price, 0).toFixed(2)}
            </div>
            <div style={{ fontSize: '0.62rem', color: '#444', marginTop: '4px' }}>{orders.filter(o => o.paymentStatus === 'unpaid').length} awaiting payment</div>
          </div>

          {/* Total orders */}
          <div style={{ background: '#0a0a0a', border: '1px solid rgba(255,255,255,0.07)', borderRadius: '7px', padding: '12px 14px' }}>
            <div style={{ fontSize: '0.6rem', fontFamily: 'monospace', letterSpacing: '0.12em', textTransform: 'uppercase', color: '#555', marginBottom: '6px' }}>Total Orders</div>
            <div style={{ fontSize: '1.35rem', fontWeight: 800, fontFamily: 'monospace', color: '#fff', lineHeight: 1 }}>{orders.length}</div>
            <div style={{ fontSize: '0.62rem', color: '#444', marginTop: '4px' }}>{orders.filter(o => o.source === 'admin').length} in-store · {orders.filter(o => o.source !== 'admin').length} online</div>
          </div>

          {/* Items sold */}
          <div style={{ background: '#0a0a0a', border: '1px solid rgba(255,255,255,0.07)', borderRadius: '7px', padding: '12px 14px' }}>
            <div style={{ fontSize: '0.6rem', fontFamily: 'monospace', letterSpacing: '0.12em', textTransform: 'uppercase', color: '#555', marginBottom: '6px' }}>Units Sold</div>
            <div style={{ fontSize: '1.35rem', fontWeight: 800, fontFamily: 'monospace', color: '#fff', lineHeight: 1 }}>
              {orders.filter(o => o.paymentStatus === 'paid').reduce((s, o) => s + o.totalQuantity, 0)}
            </div>
            <div style={{ fontSize: '0.62rem', color: '#444', marginTop: '4px' }}>confirmed paid orders only</div>
          </div>

          {/* Needs attention */}
          {(() => {
            const attention = orders.filter(needsAttention).length;
            return (
              <div style={{ background: '#0a0a0a', border: `1px solid ${attention > 0 ? 'rgba(239,68,68,0.35)' : 'rgba(255,255,255,0.07)'}`, borderRadius: '7px', padding: '12px 14px' }}>
                <div style={{ fontSize: '0.6rem', fontFamily: 'monospace', letterSpacing: '0.12em', textTransform: 'uppercase', color: '#555', marginBottom: '6px' }}>Needs Checking</div>
                <div style={{ fontSize: '1.35rem', fontWeight: 800, fontFamily: 'monospace', color: attention > 0 ? '#ef4444' : '#666', lineHeight: 1 }}>{attention}</div>
                <div style={{ fontSize: '0.62rem', color: '#444', marginTop: '4px' }}>unpaid card orders &gt;1h</div>
              </div>
            );
          })()}

          {/* Products */}
          {(() => {
            const inStock = products.filter(p => !getProductStockSummary(p).isSoldOut).length;
            const soldOut = products.filter(p => getProductStockSummary(p).isSoldOut).length;
            return (
              <div style={{ background: '#0a0a0a', border: '1px solid rgba(255,255,255,0.07)', borderRadius: '7px', padding: '12px 14px' }}>
                <div style={{ fontSize: '0.6rem', fontFamily: 'monospace', letterSpacing: '0.12em', textTransform: 'uppercase', color: '#555', marginBottom: '6px' }}>Products</div>
                <div style={{ fontSize: '1.35rem', fontWeight: 800, fontFamily: 'monospace', color: '#fff', lineHeight: 1 }}>{products.length}</div>
                <div style={{ fontSize: '0.62rem', color: '#444', marginTop: '4px' }}>{inStock} in stock · <span style={{ color: soldOut > 0 ? '#ef4444' : '#444' }}>{soldOut} sold out</span></div>
              </div>
            );
          })()}
        </div>
      </section>

      {/* Sections are switched from the admin navbar; this marks where they start. */}
      <div aria-hidden="true" className={styles.sectionAnchor} id="admin-sections" />

      {activeTab === 'bot' && <BotPanel />}
      {activeTab === 'delivery' && <DeliverySettingsPanel />}

      {/* Products Tab View */}
      {activeTab === 'products' && (
        <div>
          <div className={styles.sectionHeader}>
            <h2 className={styles.sectionTitle}>Product Catalog</h2>
            <div className={styles.productHeaderActions}>
            {products.length > 0 && !isArrangingProducts && !isChoosingHomepage && (
              <button
                className={styles.arrangeButton}
                onClick={() => setIsChoosingHomepage(true)}
                title="Choose the big picture at the top of your homepage"
                type="button"
              >
                ★ Homepage picture
              </button>
            )}
            {products.length > 1 && !isArrangingProducts && !isChoosingHomepage && (
              <button
                className={styles.arrangeButton}
                onClick={() => setIsArrangingProducts(true)}
                title="Choose which products show first on the site"
                type="button"
              >
                ⇅ Arrange shop order
              </button>
            )}
            <button
              className={styles.saveButton}
              onClick={openNewProduct}
            >
              + Create Product
            </button>
            </div>
          </div>

          {isChoosingHomepage ? (
            <HomepagePicturePanel
              onCancel={() => setIsChoosingHomepage(false)}
              onSave={handleSaveHomepagePicture}
              picks={heroPicks}
              products={products}
              saving={isSavingHomepage}
            />
          ) : isArrangingProducts ? (
            <ProductOrderPanel
              heroPicks={heroPicks}
              onCancel={() => setIsArrangingProducts(false)}
              onSave={handleSaveArrangedOrder}
              products={products}
              saving={isSavingProductOrder}
            />
          ) : (
          <div className={styles.grid}>
            {products.map((p, index) => {
              const stock = getProductStockSummary(p);

              return (
              <article className={styles.card} key={p.id}>
                {p.badge && <span className={styles.cardBadge}>{p.badge}</span>}
                <span className={styles.cardPosition} title="Place in the shop order">#{index + 1}</span>
                <div className={styles.cardImageContainer}>
                  <Image 
                    src={p.image} 
                    alt={p.imageAlt || p.name} 
                    fill 
                    className={styles.cardImage} 
                    sizes="(min-width: 900px) 25vw, 50vw"
                  />
                </div>
                <div className={styles.cardContent}>
                  <p className={styles.cardCategory}>{p.category} / {p.collectionName}</p>
                  <h3 className={styles.cardTitle}>{p.name}</h3>
                  <div className={styles.stockPills}>
                    {/* Two independent facts: whether the site shows it, and
                        whether there is anything left to sell. */}
                    {heroProductIds.has(p.id) && (
                      <button
                        className={styles.stockPillHero}
                        onClick={() => setIsChoosingHomepage(true)}
                        title={hero.automatic ? 'The site put this in the homepage picture. Tap to choose your own.' : 'You put this in the homepage picture. Tap to change it.'}
                        type="button"
                      >
                        ★ Homepage picture
                      </button>
                    )}
                    {p.visibility === 'hidden' && (
                      <span className={styles.stockPillHidden}>⊘ Hidden from site</span>
                    )}
                    <span className={stock.isSoldOut ? styles.stockPillDanger : styles.stockPill}>
                      {stock.isSoldOut ? 'Out of stock' : 'In stock'}
                    </span>
                    <span className={styles.stockPill}>{p.variants.length} size variants</span>
                    {p.wholesale && (
                      <span className={styles.stockPillBulk}>
                        {p.wholesale.minQuantity}+ @ {formatCurrency(p.wholesale.unitPrice)}
                      </span>
                    )}
                    {!stock.isSoldOut && !stock.hasUnlimitedStock && stock.totalKnownStock > 0 && (
                      <span className={styles.stockPill}>{stock.totalKnownStock} pieces</span>
                    )}
                  </div>
                  <div className={styles.cardFooter}>
                    <div className={styles.cardPriceRow}>
                      <span className={styles.cardPrice}>{formatCurrency(p.price)}</span>
                      {p.wholesale && (
                        <span className={styles.cardWholesaleNotice}>
                          Bulk: {p.wholesale.minQuantity}+
                        </span>
                      )}
                    </div>
                    <div className={styles.cardActionGrid}>
                      <a
                        className={`${styles.cardActionButton} ${styles.cardActionLive}`}
                        href={`/products/${encodeURIComponent(p.slug || p.id)}`}
                        rel="noopener noreferrer"
                        target="_blank"
                        title="View product live on storefront"
                      >
                        <span className={styles.actionIcon}>↗</span> View live
                      </a>
                      <button
                        type="button"
                        className={`${styles.cardActionButton} ${styles.cardActionDetails}`}
                        onClick={() => setDetailProduct(p)}
                        title="View comprehensive product specs and stock"
                      >
                        <span className={styles.actionIcon}>ℹ</span> Details
                      </button>
                      <button
                        type="button"
                        className={`${styles.cardActionButton} ${styles.cardActionEdit}`}
                        onClick={() => openEditProduct(p)}
                        title="Edit and update product"
                      >
                        <span className={styles.actionIcon}>✎</span> Edit / Update
                      </button>
                      <button
                        type="button"
                        className={`${styles.cardActionButton} ${styles.cardActionDanger}`}
                        onClick={() => handleDeleteProduct(p)}
                        title="Delete product"
                      >
                        <span className={styles.actionIcon}>✕</span> Delete
                      </button>
                    </div>
                    <button
                      className={styles.cardFrontButton}
                      disabled={index === 0 || isSavingProductOrder}
                      onClick={() => handleMoveProductToFront(p)}
                      title={index === 0 ? 'Already first in the shop' : 'Show this product first on the site'}
                      type="button"
                    >
                      {index === 0 ? '★ First in shop' : '⤒ Move to front'}
                    </button>
                  </div>
                </div>
              </article>
              );
            })}
          </div>
          )}
        </div>
      )}



      {/* Customer Orders Tab View */}
      {activeTab === 'orders' && (
        <div>
          <div className={styles.sectionHeader}>
            <div>
              <h2 className={styles.sectionTitle}>Customer Orders</h2>
              <p
                aria-live="polite"
                style={{ margin: '4px 0 0', fontSize: '0.72rem', color: autoSyncFailing ? '#f59e0b' : '#7a7a7a' }}
              >
                <span style={{ color: autoSyncFailing ? '#f59e0b' : '#10b981' }}>●</span>{' '}
                {autoSyncFailing
                  ? 'Can’t reach the server right now. Trying again by itself.'
                  : `Updates by itself${lastSyncedAt ? ` · last checked ${lastSyncedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}`}
              </p>
            </div>
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              <button
                className={styles.saveButton}
                onClick={() => setShowCreateOrderModal(true)}
                style={{ background: '#10b981', color: '#04140e' }}
                title="Record an order taken in person — no payment gateway, SMS sent to the customer."
              >
                + New Order
              </button>
              <button
                className={styles.saveButton}
                onClick={handleReconcilePayments}
                disabled={isReconciling}
                title="Ask Paystack about every order that has not been confirmed as paid, and settle it."
              >
                {isReconciling ? 'Checking Paystack…' : '⟳ Verify all pending payments'}
              </button>
              <button
                className={styles.saveButton}
                onClick={() => setShowCleanup(true)}
                title="Clear checkouts that were never paid: failed, abandoned or left unpaid. Confirmed orders are never touched."
              >
                🧹 Clean up unconfirmed
              </button>
              <button
                className={styles.saveButton}
                onClick={() => refreshOrders()}
                disabled={isRefreshingOrders}
                title="Orders reload by themselves every 30 seconds. Use this to reload right now."
              >
                {isRefreshingOrders ? 'Syncing...' : '↻ Sync now'}
              </button>
            </div>
          </div>

          {/* Money at a glance. `needsAttention` is the number that matters:
              paid-for orders that have not been confirmed yet would once have
              been lost entirely. */}
          {paymentSummary && paymentSummary.total > 0 && (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
                gap: '10px',
                marginBottom: 'var(--space-4)'
              }}
            >
              {[
                { label: 'Confirmed paid', value: String(paymentSummary.paid), sub: `GH₵${paymentSummary.paidRevenue.toFixed(2)} received`, color: '#10b981' },
                { label: 'Awaiting payment', value: String(paymentSummary.unpaid), sub: `GH₵${paymentSummary.unpaidValue.toFixed(2)} outstanding`, color: '#f59e0b' },
                { label: 'Needs checking', value: String(paymentSummary.needsAttention), sub: 'Unpaid card orders over 1h old', color: paymentSummary.needsAttention > 0 ? '#ef4444' : '#666' },
                { label: 'Failed / abandoned', value: String(paymentSummary.failed + paymentSummary.abandoned), sub: 'No money received', color: '#9ca3af' }
              ].map((card) => (
                <div
                  key={card.label}
                  style={{
                    background: '#0a0a0a',
                    border: `1px solid ${card.color}33`,
                    borderRadius: '6px',
                    padding: 'var(--space-3) var(--space-4)'
                  }}
                >
                  <div style={{ color: '#777', fontSize: '0.62rem', letterSpacing: '0.12em', textTransform: 'uppercase' }}>
                    {card.label}
                  </div>
                  <div style={{ color: card.color, fontSize: '1.5rem', fontWeight: 'bold', fontFamily: 'monospace', marginTop: '4px' }}>
                    {card.value}
                  </div>
                  <div style={{ color: '#666', fontSize: '0.68rem', marginTop: '2px' }}>{card.sub}</div>
                </div>
              ))}
            </div>
          )}

          {paymentSummary && paymentSummary.needsAttention > 0 && (
            <div
              style={{
                background: 'rgba(239, 68, 68, 0.08)',
                border: '1px solid rgba(239, 68, 68, 0.28)',
                borderRadius: '6px',
                padding: 'var(--space-3) var(--space-4)',
                marginBottom: 'var(--space-4)',
                color: '#ff9aa4',
                fontSize: '0.8rem',
                lineHeight: 1.55
              }}
            >
              <strong>{paymentSummary.needsAttention} card order(s)</strong> have been sitting unpaid for over an
              hour. While this page is open they are checked with Paystack every few minutes by themselves; press{' '}
              <strong>Verify all pending payments</strong> above to check them right now.
            </div>
          )}

          {orders.length > 0 && (
            <>
            <OrderDateFilters paymentWord={PAYMENT_FILTER_WORDS[paymentFilter]} view={orderView} />
            {/* Payment counts follow the chosen dates and status: "Paid (4)" under Today means 4 paid today. */}
            <div className={styles.orderFilters}>
              {([
                ['paid', `Paid (${orderView.paymentPool.filter((o) => o.paymentStatus === 'paid').length})`],
                ['unpaid', `Unpaid (${orderView.paymentPool.filter((o) => o.paymentStatus === 'unpaid').length})`],
                ['attention', `Needs checking (${orderView.paymentPool.filter(needsAttention).length})`],
                ['failed', `Failed (${orderView.paymentPool.filter((o) => o.paymentStatus === 'failed' || o.paymentStatus === 'abandoned').length})`],
                ['unconfirmed', `No number yet (${orderView.paymentPool.filter((o) => !o.orderNumber).length})`],
                ['instore', `In-store (${orderView.paymentPool.filter((o) => o.source === 'admin').length})`],
                ['all', `All (${orderView.paymentPool.length})`]
              ] as [PaymentFilter, string][]).map(([key, label]) => (
                <button
                  className={styles.filterButton}
                  key={key}
                  onClick={() => setPaymentFilter(key)}
                  style={{
                    background: paymentFilter === key ? '#fff' : 'transparent',
                    color: paymentFilter === key ? '#000' : '#888',
                    border: '1px solid rgba(255,255,255,0.12)',
                    padding: '6px 12px',
                    borderRadius: '4px',
                    fontSize: '0.7rem',
                    fontFamily: 'monospace',
                    fontWeight: 'bold',
                    letterSpacing: '0.05em',
                    textTransform: 'uppercase',
                    cursor: 'pointer'
                  }}
                  type="button"
                >
                  {label}
                </button>
              ))}
            </div>
            </>
          )}

          {activeOrder && (
            <div className={styles.activeOrderBar}>
              <span><strong>Active order</strong> {orderLabel(activeOrder)} · {activeOrder.customerName}</span>
              <div className={styles.activeOrderBarActions}>
                {!orderView.visible.some((o) => o.id === activeOrder.id) && (
                  <button onClick={() => { setPaymentFilter('all'); orderView.showEverything(); }} type="button">Show order</button>
                )}
                <button onClick={() => setActiveOrderId(null)} type="button">Clear</button>
              </div>
            </div>
          )}

          {orders.length === 0 ? (
            <div style={{ padding: 'var(--space-8) var(--space-4)', textAlign: 'center', background: '#090909', border: '1px dashed rgba(255,255,255,0.08)', borderRadius: '4px' }}>
              <p style={{ color: '#888', fontSize: '0.9rem' }}>
                No orders yet. Checkouts from the website land here live — and you can record an
                in-person sale yourself with <strong style={{ color: '#10b981' }}>+ New Order</strong>.
              </p>
            </div>
          ) : orderView.visible.length === 0 ? (
            <div className={styles.ordersFilteredEmpty}>
              <p>No orders here for these filters.</p>
              <div>
                {orderView.date !== 'all' && (
                  <button onClick={() => orderView.setDate('all')} type="button">Show all dates</button>
                )}
                {orderView.status !== 'all' && (
                  <button onClick={() => orderView.setStatus('all')} type="button">Show all statuses</button>
                )}
                {paymentFilter !== 'all' && (
                  <button onClick={() => setPaymentFilter('all')} type="button">Show all payments</button>
                )}
              </div>
            </div>
          ) : (
            <div className={styles.orderTableWrap}>
              <table className={styles.orderTable}>
                <thead>
                  <tr style={{ background: '#111', borderBottom: '1px solid rgba(255,255,255,0.08)' }}>
                    <th style={{ padding: 'var(--space-3)', color: '#aaa', fontWeight: 600 }}>Order ID</th>
                    <th style={{ padding: 'var(--space-3)', color: '#aaa', fontWeight: 600 }}>Customer Info</th>
                    <th style={{ padding: 'var(--space-3)', color: '#aaa', fontWeight: 600 }}>Items Ordered</th>
                    <th style={{ padding: 'var(--space-3)', color: '#aaa', fontWeight: 600 }}>Qty</th>
                    <th style={{ padding: 'var(--space-3)', color: '#aaa', fontWeight: 600 }}>Price</th>
                    <th style={{ padding: 'var(--space-3)', color: '#aaa', fontWeight: 600 }}>Shipping Destination</th>
                    <th style={{ padding: 'var(--space-3)', color: '#aaa', fontWeight: 600, minWidth: '230px' }}>Payment</th>
                    <th style={{ padding: 'var(--space-3)', color: '#aaa', fontWeight: 600 }}>Order Status</th>
                    <th style={{ padding: 'var(--space-3)', color: '#aaa', fontWeight: 600 }}>Date Placed</th>
                    <th style={{ padding: 'var(--space-3)', color: '#aaa', fontWeight: 600 }}>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {orderView.visible.map((o) => (
                    <tr
                      key={o.id}
                      id={`order-row-${o.id}`}
                      data-active={activeOrderId === o.id}
                      data-expanded={expandedOrders.includes(o.id)}
                      onClick={(event) => {
                        if ((event.target as Element).closest('button, a, input, select, textarea, [data-order-action]')) return;
                        setActiveOrderId((current) => current === o.id ? null : o.id);
                      }}
                      style={{
                        borderBottom: '1px solid rgba(255,255,255,0.03)',
                        // An unpaid card order left hanging gets a red rail down
                        // its left edge so it cannot be missed while scanning.
                        borderLeft: needsAttention(o) ? '3px solid #ef4444' : '3px solid transparent',
                        background:
                          highlightOrderId === o.id
                            ? 'rgba(16, 185, 129, 0.1)'
                            : o.paymentStatus === 'paid'
                            ? 'transparent'
                            : 'rgba(245, 158, 11, 0.03)',
                        opacity: busyOrderId === o.id ? 0.55 : 1,
                        transition: 'opacity 0.15s, background 0.3s'
                      }}
                    >
                      <td data-label="Order" style={{ padding: 'var(--space-3)', color: '#555' }}>
                        {o.orderNumber ? (
                          <div style={{ color: '#ddd', fontWeight: 700 }}>#{o.orderNumber}</div>
                        ) : (
                          <div className={styles.unconfirmedBadge} title="No order number until the payment is confirmed">
                            UNCONFIRMED
                            <small>Number given once paid</small>
                          </div>
                        )}
                        <button
                          aria-label={activeOrderId === o.id ? `Clear active order ${orderLabel(o)}` : `Mark order ${orderLabel(o)} active`}
                          aria-pressed={activeOrderId === o.id}
                          className={`${styles.orderActiveButton} ${activeOrderId === o.id ? styles.orderActiveButtonSelected : ''}`}
                          onClick={() => setActiveOrderId((current) => current === o.id ? null : o.id)}
                          type="button"
                        >
                          {activeOrderId === o.id ? 'Active' : 'Mark active'}
                        </button>
                        <button className={styles.orderExpandButton} aria-expanded={expandedOrders.includes(o.id)} onClick={() => setExpandedOrders((current) => current.includes(o.id) ? current.filter((id) => id !== o.id) : [...current, o.id])} type="button">
                          {expandedOrders.includes(o.id) ? 'Less details' : 'More details'}
                        </button>
                        {o.source === 'admin' && (
                          <div
                            style={{
                              display: 'inline-block',
                              marginTop: '4px',
                              background: 'rgba(16, 185, 129, 0.14)',
                              color: '#10b981',
                              border: '1px solid rgba(16, 185, 129, 0.35)',
                              borderRadius: '3px',
                              padding: '1px 5px',
                              fontSize: '0.58rem',
                              fontWeight: 'bold',
                              letterSpacing: '0.08em'
                            }}
                            title="Recorded by hand in the admin panel"
                          >
                            IN-STORE
                          </div>
                        )}
                      </td>
                      <td data-label="Customer" style={{ padding: 'var(--space-3)' }}>
                        <div style={{ fontWeight: 'bold', color: '#fff' }}>{o.customerName || 'Walk-in customer'}</div>
                        <div style={{ color: '#aaa', fontSize: '0.75rem' }}>{o.customerPhone || 'No phone'}</div>
                        <div style={{ color: '#777', fontSize: '0.7rem' }}>{o.customerEmail || 'No email'}</div>
                        {o.source === 'admin' && !o.smsSent && <span className={styles.smsNotSentBadge}>SMS not sent</span>}
                      </td>
                      <td data-label="Items" style={{ padding: 'var(--space-3)', minWidth: '260px' }}>
                        <div style={{ display: 'grid', gap: '6px' }}>
                          {o.items.map((item, index) => (
                            <div key={`${item.productSlug}-${item.color}-${item.size}-${index}`}>
                              <div style={{ color: '#10b981', fontWeight: 'bold' }}>{item.productName}</div>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '4px', marginTop: '2px', flexWrap: 'wrap' }}>
                                <span style={{ background: 'rgba(255,255,255,0.08)', padding: '2px 6px', borderRadius: '3px' }}>
                                  {item.color}
                                </span>
                                <span style={{ background: 'rgba(16,185,129,0.15)', color: '#10b981', padding: '2px 6px', borderRadius: '3px' }}>
                                  {item.size}
                                </span>
                                <span style={{ background: 'rgba(215,38,56,0.18)', color: '#ff6b7a', padding: '2px 6px', borderRadius: '3px', fontWeight: 'bold' }}>
                                  &times;{item.quantity}
                                </span>
                                <span style={{ color: '#777', fontSize: '0.75rem' }}>
                                  @ GH₵{item.unitPrice} = GH₵{item.lineTotal.toFixed(2)}
                                </span>
                              </div>
                            </div>
                          ))}
                        </div>
                      </td>
                      <td data-label="Quantity" style={{ padding: 'var(--space-3)', color: '#fff', fontWeight: 'bold', textAlign: 'center' }}>
                        {o.totalQuantity}
                      </td>
                      <td data-label="Total" style={{ padding: 'var(--space-3)', color: '#fff', fontWeight: 'bold', whiteSpace: 'nowrap' }}>
                        GH₵{o.price.toFixed(2)}
                        <div style={{ color: '#666', fontSize: '0.7rem', fontWeight: 'normal', marginTop: '2px' }}>
                          sub GH₵{o.subtotal.toFixed(2)}
                          {o.extras.length > 0 && (
                            <span style={{ color: '#60a5fa' }}>
                              {' '}
                              + svc GH₵{sumOrderExtras(o.extras).toFixed(2)}
                            </span>
                          )}
                          {o.discount > 0 ? (
                            <span style={{ color: '#10b981' }}> − disc GH₵{o.discount.toFixed(2)}</span>
                          ) : o.extras.length === 0 ? (
                            <> + fee GH₵{o.serviceCharge.toFixed(2)}</>
                          ) : null}
                        </div>
                        {/* Named, not just totalled: "what is this GH₵50 for?" is
                            the question a merchant gets asked days later. */}
                        {o.extras.length > 0 && (
                          <div style={{ color: '#60a5fa', fontSize: '0.66rem', fontWeight: 'normal', marginTop: '3px' }}>
                            {o.extras.map((extra) => `${extra.label} GH₵${extra.amount.toFixed(2)}`).join(', ')}
                          </div>
                        )}
                      </td>
                      <td data-label="Ship to" style={{ padding: 'var(--space-3)' }}>
                        <div style={{ color: '#f5f3ee' }}>{o.shippingAddress || 'No address'}</div>
                        <div style={{ color: '#888', fontSize: '0.75rem' }}>{o.shippingCity || 'No region'}</div>
                        {usesRelay(o.deliveryMethod) && o.relay && (
                          <RelayOrderCell notify={triggerNotification} onUpdated={(updated) => patchOrder(updated, o.id)} order={o} />
                        )}
                        {o.deliveryMethod === 'store-pickup' && <div style={{ color: '#34d399', fontSize: '0.72rem', fontWeight: 700, marginTop: '4px' }}>🏬 {STORE_PICKUP_LABEL} · customer collects</div>}
                        {o.deliveryMethod && o.deliveryMethod !== 'none' && o.deliveryMethod !== 'store-pickup' && !usesRelay(o.deliveryMethod) && <div style={{ color: o.deliveryMethod === 'urgent' ? '#f5b459' : '#aaa', fontSize: '0.72rem', marginTop: '4px' }}>{o.deliveryMethod === 'urgent' ? `${URGENT_STATION_DELIVERY_LABEL} · +${formatCurrency(o.deliveryFee || 0)}` : o.deliveryMethod === 'station' ? `${OUTSIDE_ACCRA_STATION_DELIVERY_LABEL} (${formatCurrency(o.deliveryFee || 0)})` : o.deliveryMethod === 'location' ? `${describeDelivery('location', o.deliveryFee || 0).label}${o.deliveryFee ? ` · ${formatCurrency(o.deliveryFee)}` : ''}` : `${FREE_STATION_DELIVERY_LABEL} · Monday, Wednesday and Friday`}</div>}
                      </td>
                      <td data-label="Payment" style={{ padding: 'var(--space-3)', verticalAlign: 'top' }}>
                        {(() => {
                          const badge = paymentBadge(o);
                          const reference = o.paymentReference || o.momoNumber;
                          const busy = busyOrderId === o.id;

                          return (
                            <div style={{ display: 'grid', gap: '6px' }}>
                              <span
                                style={{
                                  background: badge.background,
                                  color: badge.color,
                                  border: `1px solid ${badge.color}66`,
                                  padding: '4px 9px',
                                  borderRadius: '4px',
                                  fontWeight: 'bold',
                                  fontSize: '0.72rem',
                                  letterSpacing: '0.06em',
                                  justifySelf: 'start'
                                }}
                              >
                                {badge.label}
                              </span>

                              <div style={{ color: '#999', fontSize: '0.7rem', lineHeight: 1.6 }}>
                                <div>{paymentMethodLabel(o)}</div>

                                {o.paymentStatus === 'paid' && (
                                  <div style={{ color: '#10b981' }}>
                                    GH₵{Number(o.amountPaid ?? o.price).toFixed(2)} received
                                    {o.paidAt ? ` · ${formatAdminDateTime(o.paidAt)}` : ''}
                                  </div>
                                )}

                                {reference && (
                                  <div
                                    data-order-action
                                    onClick={() => {
                                      navigator.clipboard?.writeText(reference);
                                      triggerNotification('Payment reference copied.', 'success');
                                    }}
                                    style={{ color: '#777', cursor: 'copy', wordBreak: 'break-all' }}
                                    title="Click to copy — search this on your Paystack dashboard"
                                  >
                                    Ref: {reference}
                                  </div>
                                )}

                                {o.paymentVerifiedBy && (
                                  <div style={{ color: '#555', fontSize: '0.66rem' }}>
                                    Confirmed by: {o.paymentVerifiedBy}
                                    {o.lastVerifiedAt ? ` · checked ${formatAdminDateTime(o.lastVerifiedAt)}` : ''}
                                  </div>
                                )}

                                {o.gatewayResponse && o.paymentStatus !== 'paid' && (
                                  <div style={{ color: '#ff8a94', fontSize: '0.66rem' }}>{o.gatewayResponse}</div>
                                )}

                                {o.paymentNote && (
                                  <div style={{ color: '#a78bfa', fontSize: '0.66rem' }}>Note: {o.paymentNote}</div>
                                )}
                              </div>

                              <PhonePayment order={o} onUpdated={(updated) => patchOrder(updated, o.id)} />
                              <div style={{ display: 'flex', gap: '5px', flexWrap: 'wrap', marginTop: '2px' }}>
                                {o.paymentMethod === 'PAYSTACK' && (
                                  <button
                                    onClick={() => handleVerifyPayment(o.id)}
                                    disabled={busy}
                                    title="Ask Paystack directly whether this transaction was paid, and update the order."
                                    style={{
                                      background: 'rgba(59, 130, 246, 0.15)',
                                      color: '#60a5fa',
                                      border: '1px solid rgba(59, 130, 246, 0.35)',
                                      padding: '4px 8px',
                                      fontSize: '0.66rem',
                                      borderRadius: '4px',
                                      cursor: busy ? 'wait' : 'pointer',
                                      fontWeight: 'bold',
                                      fontFamily: 'var(--font-mono), monospace',
                                      whiteSpace: 'nowrap'
                                    }}
                                    type="button"
                                  >
                                    {busy ? '…' : '⟳ Check Paystack'}
                                  </button>
                                )}

                                {!isPhonePayment(o.paymentReference) && (o.paymentStatus !== 'paid' ? (
                                  <button
                                    onClick={() => handleMarkPaid(o)}
                                    disabled={busy}
                                    title="Record money received outside Paystack (cash, transfer, direct MoMo)."
                                    style={{
                                      background: 'rgba(16, 185, 129, 0.15)',
                                      color: '#10b981',
                                      border: '1px solid rgba(16, 185, 129, 0.35)',
                                      padding: '4px 8px',
                                      fontSize: '0.66rem',
                                      borderRadius: '4px',
                                      cursor: busy ? 'wait' : 'pointer',
                                      fontWeight: 'bold',
                                      fontFamily: 'var(--font-mono), monospace',
                                      whiteSpace: 'nowrap'
                                    }}
                                    type="button"
                                  >
                                    ✓ Mark paid
                                  </button>
                                ) : (
                                  <button
                                    onClick={() => handleMarkUnpaid(o)}
                                    disabled={busy}
                                    title="Undo a payment confirmation made in error."
                                    style={{
                                      background: 'transparent',
                                      color: '#777',
                                      border: '1px solid rgba(255,255,255,0.14)',
                                      padding: '4px 8px',
                                      fontSize: '0.66rem',
                                      borderRadius: '4px',
                                      cursor: busy ? 'wait' : 'pointer',
                                      fontFamily: 'var(--font-mono), monospace',
                                      whiteSpace: 'nowrap'
                                    }}
                                    type="button"
                                  >
                                    Undo paid
                                  </button>
                                ))}

                                {/* An undelivered confirmation is invisible unless
                                    it is surfaced here — the customer simply never
                                    hears from us.

                                    Offered only where a confirmation is truthful:
                                    money received, or an order the merchant took
                                    themselves. Texting "order confirmed" to someone
                                    who abandoned checkout would be a lie. */}
                                {!o.smsSent && o.source !== 'admin' && o.paymentStatus === 'paid' && (
                                  <button
                                    onClick={() => handleResendSms(o)}
                                    disabled={busy}
                                    title="Send this order's confirmation text to the customer again."
                                    style={{
                                      background: 'rgba(245, 158, 11, 0.15)',
                                      color: '#f59e0b',
                                      border: '1px solid rgba(245, 158, 11, 0.35)',
                                      padding: '4px 8px',
                                      fontSize: '0.66rem',
                                      borderRadius: '4px',
                                      cursor: busy ? 'wait' : 'pointer',
                                      fontWeight: 'bold',
                                      fontFamily: 'var(--font-mono), monospace',
                                      whiteSpace: 'nowrap'
                                    }}
                                    type="button"
                                  >
                                    ✉ Send SMS
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })()}
                      </td>
                      <td data-label="Status" style={{ padding: 'var(--space-3)' }}>
                        <select
                          value={o.status || 'Pending'}
                          onChange={(e) => handleUpdateOrderStatus(o.id, e.target.value)}
                          style={{
                            background: o.status === 'Pending' ? 'rgba(245, 158, 11, 0.15)' :
                                        o.status === 'Processing' ? 'rgba(59, 130, 246, 0.15)' :
                                        o.status === 'Shipped' ? 'rgba(139, 92, 246, 0.15)' :
                                        o.status === 'Delivered' ? 'rgba(16, 185, 129, 0.15)' : 'rgba(239, 68, 68, 0.15)',
                            color: o.status === 'Pending' ? '#f59e0b' :
                                   o.status === 'Processing' ? '#3b82f6' :
                                   o.status === 'Shipped' ? '#8b5cf6' :
                                   o.status === 'Delivered' ? '#10b981' : '#ef4444',
                            border: '1px solid currentColor',
                            padding: '4px 8px',
                            borderRadius: '4px',
                            fontWeight: 'bold',
                            fontSize: '0.75rem',
                            cursor: 'pointer',
                            outline: 'none'
                          }}
                        >
                          <option value="Awaiting Payment" style={{ background: '#111', color: '#f59e0b' }}>Awaiting Payment</option>
                          <option value="Pending" style={{ background: '#111', color: '#f59e0b' }}>Pending</option>
                          <option value="Processing" style={{ background: '#111', color: '#3b82f6' }}>Processing</option>
                          {/* Same statuses; a store pickup reads them as the customer does. */}
                          <option value="Shipped" style={{ background: '#111', color: '#8b5cf6' }}>{o.deliveryMethod === 'store-pickup' ? 'Ready for pickup' : 'Shipped'}</option>
                          <option value="Delivered" style={{ background: '#111', color: '#10b981' }}>{o.deliveryMethod === 'store-pickup' ? 'Collected' : 'Delivered'}</option>
                          <option value="Cancelled" style={{ background: '#111', color: '#ef4444' }}>Cancelled</option>
                          <option value="Payment Failed" style={{ background: '#111', color: '#ef4444' }}>Payment Failed</option>
                        </select>

                        {(() => {
                          const dueAt = autoDeliveryDueAt(o);
                          if (dueAt) {
                            const left = dueAt.getTime() - reportNow.getTime();
                            return (
                              <div
                                className={styles.autoDeliverNote}
                                title={`Marked Delivered on its own ${AUTO_DELIVER_AFTER_HOURS}h after it went into Processing or Shipped · ${formatAdminDateTime(dueAt.toISOString())}`}
                              >
                                {left > 0 ? `Auto-delivers in ${formatTimeLeft(left)}` : 'Marking delivered…'}
                              </div>
                            );
                          }
                          if (o.status === 'Delivered' && o.autoDeliveredAt) {
                            return (
                              <div className={styles.autoDeliveredNote} title="Marked Delivered automatically">
                                ✓ Auto · {formatAdminDateTime(o.autoDeliveredAt)}
                              </div>
                            );
                          }
                          return null;
                        })()}

                        {o.status === 'Shipped' && !o.shippedSmsSent && o.deliveryMethod !== 'relay-pickup' && (
                          <button
                            type="button"
                            className={styles.smsEditButton}
                            onClick={() => handleUpdateOrderStatus(o.id, 'Shipped')}
                          >
                            {o.deliveryMethod === 'store-pickup' ? 'Retry ready-for-pickup SMS' : 'Retry shipping SMS'}
                          </button>
                        )}

                        {/* Fulfilment and money are separate states: shipping an
                            unpaid order is a decision, never an accident. */}
                        {o.paymentStatus !== 'paid' &&
                          ['Processing', 'Shipped', 'Delivered'].includes(o.status) && (
                            <div style={{ color: '#ef4444', fontSize: '0.65rem', marginTop: '6px', maxWidth: '130px', lineHeight: 1.4 }}>
                              ⚠ Being fulfilled while unpaid
                            </div>
                          )}
                      </td>
                      <td data-label="Placed" style={{ padding: 'var(--space-3)', color: '#777' }}>{formatAdminDateTime(o.createdAt)}</td>
                      <td data-label="Actions" style={{ padding: 'var(--space-3)' }}>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                          {o.source === 'admin' && !isPhonePayment(o.paymentReference) && (
                            <button className={styles.smsEditButton} onClick={() => setEditOrder(o)} type="button">
                              Edit order
                            </button>
                          )}
                          {o.source === 'admin' && (
                            <button className={styles.smsEditButton} onClick={() => setSmsOrder(o)} type="button">
                              Edit phone / SMS
                            </button>
                          )}
                          <button
                            onClick={() => handlePrintOrder(o)}
                            style={{
                              background: 'rgba(16, 185, 129, 0.15)',
                              color: '#10b981',
                              border: '1px solid rgba(16, 185, 129, 0.3)',
                              padding: '6px 12px',
                              fontSize: '0.75rem',
                              borderRadius: '4px',
                              cursor: 'pointer',
                              fontWeight: 'bold',
                              fontFamily: 'var(--font-mono), monospace',
                              textTransform: 'uppercase',
                              letterSpacing: '0.05em',
                              whiteSpace: 'nowrap'
                            }}
                          >
                            ⎙ Print
                          </button>
                          {!o.orderNumber && (
                            <button
                              className={styles.clearOrderButton}
                              disabled={busyOrderId === o.id || !isClearable(o, SINGLE_ORDER_CRITERIA, reportNow.getTime())}
                              onClick={() => handleClearOrder(o)}
                              title={isClearable(o, SINGLE_ORDER_CRITERIA, reportNow.getTime())
                                ? 'Check with Paystack once more, then clear this unconfirmed checkout.'
                                : `Can be cleared once it is ${MIN_CLEANUP_AGE_HOURS} hour old and not being fulfilled.`}
                              type="button"
                            >
                              🧹 Clear
                            </button>
                          )}
                          {o.orderNumber && (
                          <button
                            onClick={() => handleDeleteOrder(o)}
                            style={{
                              background: 'rgba(239, 68, 68, 0.15)',
                              color: '#ef4444',
                              border: '1px solid rgba(239, 68, 68, 0.3)',
                              padding: '6px 12px',
                              fontSize: '0.75rem',
                              borderRadius: '4px',
                              cursor: 'pointer',
                              fontWeight: 'bold',
                              fontFamily: 'var(--font-mono), monospace',
                              textTransform: 'uppercase',
                              letterSpacing: '0.05em'
                            }}
                          >
                            Delete
                          </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {showCleanup && (
        <CleanupOrdersModal
          now={reportNow.getTime()}
          onClose={() => setShowCleanup(false)}
          onDone={(data) => {
            ordersChangeSeq.current += 1;
            applyOrdersResponse(data);
            triggerNotification(data.message, data.cleanup.cleared > 0 || data.cleanup.rescued.length > 0 ? 'success' : 'error');
          }}
          orders={orders}
        />
      )}

      {/* In-person order creation */}
      {showCreateOrderModal && (
        <CreateOrderModal
          onClose={() => setShowCreateOrderModal(false)}
          onCreated={handleOrderCreated}
          onSmsUpdated={(updated) => patchOrder(updated, updated.id)}
          onPrint={handlePrintOrder}
          products={products}
        />
      )}

      {editOrder && (
        <CreateOrderModal
          key={editOrder.id}
          initialOrder={editOrder}
          onClose={() => setEditOrder(null)}
          onCreated={() => {}}
          onUpdated={(updated) => {
            patchOrder(updated, updated.id);
            triggerNotification(`Order ${orderLabel(updated)} updated.`, 'success');
            void refreshProductInventory();
          }}
          onSmsUpdated={(updated) => patchOrder(updated, updated.id)}
          onPrint={handlePrintOrder}
          products={products}
        />
      )}

      {smsOrder && (
        <SmsOrderEditor
          key={smsOrder.id}
          onClose={() => setSmsOrder(null)}
          onSaved={(updated, message, sent) => {
            patchOrder(updated, updated.id);
            triggerNotification(message, sent || updated.smsDeferred || updated.smsSent ? 'success' : 'error');
          }}
          order={smsOrder}
        />
      )}

      {/* Product Detail Modal ─ clean info sheet, easy to screenshot or print */}
      {detailProduct && (() => {
        const p = detailProduct;
        const stock = getProductStockSummary(p);
        const safeVariants = Array.isArray(p.variants) ? p.variants : [];
        const safeDetails: string[] = Array.isArray(p.details)
          ? p.details
          : (typeof (p as any).details === 'string' && (p as any).details ? [(p as any).details] : []);
        const safeCare: string[] = Array.isArray(p.care)
          ? p.care
          : (typeof (p as any).care === 'string' && (p as any).care ? [(p as any).care] : []);
        const safeColorImages = (p.colorImages && typeof p.colorImages === 'object') ? p.colorImages : {};

        // Group variants by colour
        const byColor = safeVariants.reduce<Record<string, typeof safeVariants>>((acc, v) => {
          if (!acc[v.color]) acc[v.color] = [];
          acc[v.color].push(v);
          return acc;
        }, {});

        const handlePrintDetail = () => {
          const origin = window.location.origin;
          const logoSrc = `${origin}/assets/icons/redoxlogo-white.png`;
          const colorRows = Object.entries(byColor).map(([color, variants]) => `
            <tr style="border-bottom:1px solid #f0f0f0">
              <td style="padding:8px 12px;font-weight:700;color:#111">${color}</td>
              <td style="padding:8px 12px">
                ${variants.map(v => `<span style="display:inline-block;margin:2px 3px;padding:3px 8px;border-radius:3px;font-size:11px;font-weight:700;background:${v.stockStatus==='in_stock'?'#e8f8f0':'#fdf0f0'};color:${v.stockStatus==='in_stock'?'#0b7a45':'#c0392b'}">${v.size} ${v.inventory != null ? `(${v.inventory})` : ''}</span>`).join('')}
              </td>
            </tr>`).join('');

          const html = `<!DOCTYPE html><html><head><meta charset="utf-8"/><title>${p.name} — Product Sheet</title>
          <style>*{box-sizing:border-box}body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;margin:0;padding:20px;background:#f5f5f5;color:#111}
          .sheet{max-width:700px;margin:0 auto;background:#fff;border-radius:8px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,0.12)}
          .header{background:#111;padding:20px 24px;display:flex;align-items:center;gap:16px}
          .header img{height:36px;width:auto;object-fit:contain}
          .header h1{color:#fff;font-size:18px;font-weight:800;letter-spacing:0.04em;margin:0;text-transform:uppercase}
          .body{padding:24px}
          .row{display:flex;gap:24px}
          .img-wrap{width:200px;flex-shrink:0;border-radius:6px;overflow:hidden;border:1px solid #eee}
          .img-wrap img{width:100%;display:block;object-fit:cover}
          .info{flex:1}
          h2{font-size:22px;font-weight:800;margin:0 0 4px}
          .price{font-size:20px;font-weight:800;color:#111;margin:0 0 12px}
          .badge{display:inline-block;padding:3px 10px;border-radius:3px;font-size:11px;font-weight:700;background:#111;color:#fff;margin-bottom:10px;text-transform:uppercase;letter-spacing:0.08em}
          .meta-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:16px}
          .meta-item .l{font-size:10px;text-transform:uppercase;letter-spacing:0.1em;color:#999;margin-bottom:2px}
          .meta-item .v{font-size:13px;font-weight:600;color:#111}
          .section-title{font-size:10px;text-transform:uppercase;letter-spacing:0.14em;color:#999;margin:16px 0 6px;font-weight:700}
          table{width:100%;border-collapse:collapse;font-size:13px}
          th{background:#f8f8f8;padding:8px 12px;text-align:left;font-size:10px;text-transform:uppercase;letter-spacing:0.1em;color:#888;font-weight:700}
          .desc{font-size:13px;line-height:1.6;color:#444;margin-top:12px}
          ul{margin:0;padding-left:18px;font-size:13px;color:#444;line-height:1.8}
          .footer{margin-top:20px;padding:12px 24px;background:#f8f8f8;font-size:11px;color:#999;text-align:center;border-top:1px solid #eee}
          @media print{body{background:#fff;padding:0}.sheet{box-shadow:none}}</style></head>
          <body><div class="sheet">
            <div class="header"><img src="${logoSrc}" alt="RedoxDesignx"/><h1>${p.name}</h1></div>
            <div class="body">
              <div class="row">
                <div class="img-wrap"><img src="${p.image}" alt="${p.name}"/></div>
                <div class="info">
                  ${p.badge ? `<div class="badge">${p.badge}</div>` : ''}
                  <h2>${p.name}</h2>
                  <div class="price">GH₵${Number(p.price).toFixed(2)}${p.compareAtPrice ? ` <span style="text-decoration:line-through;color:#bbb;font-size:15px">GH₵${Number(p.compareAtPrice).toFixed(2)}</span>` : ''}</div>
                  <div class="meta-grid">
                    <div class="meta-item"><div class="l">Category</div><div class="v">${p.category || '—'}</div></div>
                    <div class="meta-item"><div class="l">Collection</div><div class="v">${p.collectionName || '—'}</div></div>
                    <div class="meta-item"><div class="l">Material</div><div class="v">${p.material || '—'}</div></div>
                    <div class="meta-item"><div class="l">Fit</div><div class="v">${p.fit || '—'}</div></div>
                    <div class="meta-item"><div class="l">Rating</div><div class="v">${p.rating ? `${p.rating} / 5` : '—'}</div></div>
                    <div class="meta-item"><div class="l">Stock status</div><div class="v" style="color:${stock.isSoldOut?'#c0392b':'#0b7a45'}">${stock.isSoldOut ? 'Sold out' : `In stock${!stock.hasUnlimitedStock && stock.totalKnownStock > 0 ? ` (${stock.totalKnownStock} pcs)` : ''}`}</div></div>
                    <div class="meta-item"><div class="l">Visibility</div><div class="v">${p.visibility === 'hidden' ? '⊘ Hidden' : '✓ Visible'}</div></div>
                    <div class="meta-item"><div class="l">SKU base / ID</div><div class="v">${p.id}</div></div>
                  </div>
                  ${p.wholesale ? `<div style="padding:8px 12px;background:#fffbe8;border:1px solid #f6e05e;border-radius:5px;font-size:12px;color:#7d6608"><strong>Wholesale:</strong> ${p.wholesale.minQuantity}+ pcs @ GH₵${Number(p.wholesale.unitPrice).toFixed(2)} each</div>` : ''}
                </div>
              </div>
              ${p.description ? `<div class="section-title">Description</div><div class="desc">${p.description}</div>` : ''}
              ${p.details && p.details.length > 0 ? `<div class="section-title">Details</div><ul>${p.details.map(d => `<li>${d}</li>`).join('')}</ul>` : ''}
              ${p.care && p.care.length > 0 ? `<div class="section-title">Care Instructions</div><ul>${p.care.map(c => `<li>${c}</li>`).join('')}</ul>` : ''}
              <div class="section-title">Stock by Colour & Size</div>
              <table><thead><tr><th>Colour</th><th>Sizes & Stock</th></tr></thead><tbody>${colorRows}</tbody></table>
            </div>
            <div class="footer">Generated ${formatAdminDateTime(new Date())} · redoxdesignx.com</div>
          </div></body></html>`;

          const w = window.open('', '_blank', 'width=860,height=1000');
          if (!w) { triggerNotification('Allow pop-ups to open the print view.', 'error'); return; }
          w.document.open(); w.document.write(html); w.document.close();
          w.onload = () => { w.focus(); w.print(); };
        };

        return (
          <div className={styles.modalOverlay} onClick={(e) => { if (e.target === e.currentTarget) setDetailProduct(null); }}>
            <div className={styles.modalContent} style={{ maxWidth: '720px' }}>
              {/* Header */}
              <div className={styles.modalHeader}>
                <h3 className={styles.modalTitle} style={{ gap: '10px' }}>
                  <span style={{ width: '8px', height: '8px', borderRadius: '50%', background: p.visibility === 'hidden' ? '#a78bfa' : '#10b981', display: 'inline-block', flexShrink: 0 }} />
                  {p.name}
                </h3>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                  <button
                    onClick={handlePrintDetail}
                    style={{ background: 'rgba(16,185,129,0.15)', color: '#10b981', border: '1px solid rgba(16,185,129,0.35)', padding: '7px 14px', borderRadius: '4px', fontSize: '0.72rem', fontFamily: 'monospace', fontWeight: 700, cursor: 'pointer', textTransform: 'uppercase', letterSpacing: '0.05em', whiteSpace: 'nowrap' }}
                  >
                    ⎙ Print / Screenshot
                  </button>
                  <button className={styles.closeButton} onClick={() => setDetailProduct(null)}>&times;</button>
                </div>
              </div>

              {/* Body */}
              <div style={{ padding: 'var(--space-5) var(--space-6)', display: 'grid', gap: 'var(--space-5)' }}>

                {/* Top row: image + key facts */}
                <div className={styles.detailTopGrid}>
                  <div className={styles.detailImageWrapper}>
                    <Image src={p.image || '/assets/icons/redoxlogo.png'} alt={p.name} fill style={{ objectFit: 'contain' }} sizes="180px" />
                  </div>

                  <div>
                    {p.badge && (
                      <span style={{ display: 'inline-block', marginBottom: '8px', background: '#111', color: '#fff', border: '1px solid rgba(255,255,255,0.12)', borderRadius: '3px', padding: '3px 10px', fontSize: '0.65rem', fontFamily: 'monospace', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.08em' }}>
                        {p.badge}
                      </span>
                    )}
                    <h2 style={{ margin: '0 0 2px', fontSize: 'var(--text-xl)', fontWeight: 800, color: '#fff' }}>{p.name}</h2>
                    <div style={{ display: 'flex', alignItems: 'baseline', gap: '10px', marginBottom: '14px' }}>
                      <span style={{ fontSize: '1.4rem', fontWeight: 800, fontFamily: 'monospace', color: '#fff' }}>GH₵{Number(p.price).toFixed(2)}</span>
                      {p.compareAtPrice && <span style={{ fontSize: '0.9rem', color: '#555', textDecoration: 'line-through', fontFamily: 'monospace' }}>GH₵{Number(p.compareAtPrice).toFixed(2)}</span>}
                    </div>

                    <div className={styles.detailMetaGrid}>
                      {[
                        ['Category', p.category || '—'],
                        ['Collection', p.collectionName || '—'],
                        ['Material', p.material || '—'],
                        ['Fit', p.fit || '—'],
                        ['Rating', p.rating ? `${p.rating} / 5 (${p.reviewCount} reviews)` : '—'],
                        ['Visibility', p.visibility === 'hidden' ? '⊘ Hidden from site' : '✓ Live on site'],
                      ].map(([label, value]) => (
                        <div key={label}>
                          <div style={{ fontSize: '0.6rem', fontFamily: 'monospace', textTransform: 'uppercase', letterSpacing: '0.1em', color: '#555', marginBottom: '2px' }}>{label}</div>
                          <div style={{ color: label === 'Visibility' ? (p.visibility === 'hidden' ? '#a78bfa' : '#10b981') : '#ddd', fontWeight: 600 }}>{value}</div>
                        </div>
                      ))}
                    </div>

                    {/* stock status */}
                    <div style={{ marginTop: '12px', display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                      <span style={{ padding: '4px 10px', borderRadius: '4px', fontSize: '0.7rem', fontFamily: 'monospace', fontWeight: 700, background: stock.isSoldOut ? 'rgba(239,68,68,0.14)' : 'rgba(16,185,129,0.14)', color: stock.isSoldOut ? '#ef4444' : '#10b981', border: `1px solid ${stock.isSoldOut ? 'rgba(239,68,68,0.3)' : 'rgba(16,185,129,0.3)'}` }}>
                        {stock.isSoldOut ? 'SOLD OUT' : `IN STOCK${!stock.hasUnlimitedStock && stock.totalKnownStock > 0 ? ` · ${stock.totalKnownStock} pcs` : ''}`}
                      </span>
                      <span style={{ padding: '4px 10px', borderRadius: '4px', fontSize: '0.7rem', fontFamily: 'monospace', fontWeight: 700, background: 'rgba(255,255,255,0.05)', color: '#888', border: '1px solid rgba(255,255,255,0.08)' }}>
                        {safeVariants.length} variants
                      </span>
                      {p.wholesale && (
                        <span style={{ padding: '4px 10px', borderRadius: '4px', fontSize: '0.7rem', fontFamily: 'monospace', fontWeight: 700, background: 'rgba(245,158,11,0.12)', color: '#f6c667', border: '1px solid rgba(245,158,11,0.3)' }}>
                          Bulk: {p.wholesale.minQuantity}+ @ GH₵{Number(p.wholesale.unitPrice).toFixed(2)}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {/* Description */}
                {p.description && (
                  <div>
                    <div style={{ fontSize: '0.6rem', fontFamily: 'monospace', textTransform: 'uppercase', letterSpacing: '0.14em', color: '#555', marginBottom: '6px' }}>Description</div>
                    <p style={{ margin: 0, color: '#bbb', fontSize: '0.85rem', lineHeight: 1.65 }}>{p.description}</p>
                  </div>
                )}

                {/* Details + Care side by side */}
                {(safeDetails.length > 0 || safeCare.length > 0) && (
                  <div className={styles.detailSideBySide}>
                    {safeDetails.length > 0 && (
                      <div>
                        <div style={{ fontSize: '0.6rem', fontFamily: 'monospace', textTransform: 'uppercase', letterSpacing: '0.14em', color: '#555', marginBottom: '6px' }}>Details</div>
                        <ul style={{ margin: 0, paddingLeft: '16px', color: '#bbb', fontSize: '0.82rem', lineHeight: 1.8 }}>
                          {safeDetails.map((d: string, i: number) => <li key={i}>{d}</li>)}
                        </ul>
                      </div>
                    )}
                    {safeCare.length > 0 && (
                      <div>
                        <div style={{ fontSize: '0.6rem', fontFamily: 'monospace', textTransform: 'uppercase', letterSpacing: '0.14em', color: '#555', marginBottom: '6px' }}>Care</div>
                        <ul style={{ margin: 0, paddingLeft: '16px', color: '#bbb', fontSize: '0.82rem', lineHeight: 1.8 }}>
                          {safeCare.map((c: string, i: number) => <li key={i}>{c}</li>)}
                        </ul>
                      </div>
                    )}
                  </div>
                )}

                {/* Stock by colour & size */}
                <div>
                  <div style={{ fontSize: '0.6rem', fontFamily: 'monospace', textTransform: 'uppercase', letterSpacing: '0.14em', color: '#555', marginBottom: '8px' }}>Stock by Colour & Size</div>
                  <div style={{ display: 'grid', gap: '6px' }}>
                    {Object.entries(byColor).map(([color, variants]) => (
                      <div key={color} style={{ background: '#0a0a0a', border: '1px solid rgba(255,255,255,0.05)', borderRadius: '6px', padding: '10px 14px', display: 'grid', gridTemplateColumns: '120px 1fr', gap: '10px', alignItems: 'center' }}>
                        <div style={{ fontWeight: 700, color: '#ddd', fontSize: '0.82rem' }}>{color}</div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px' }}>
                          {variants.map((v) => (
                            <span
                              key={v.id || `${color}-${v.size}`}
                              style={{
                                padding: '3px 9px',
                                borderRadius: '3px',
                                fontSize: '0.72rem',
                                fontFamily: 'monospace',
                                fontWeight: 700,
                                background: v.stockStatus === 'in_stock' ? 'rgba(16,185,129,0.12)' : 'rgba(239,68,68,0.12)',
                                color: v.stockStatus === 'in_stock' ? '#10b981' : '#ef4444',
                                border: `1px solid ${v.stockStatus === 'in_stock' ? 'rgba(16,185,129,0.25)' : 'rgba(239,68,68,0.25)'}`,
                              }}
                              title={v.sku}
                            >
                              {v.size}{v.inventory != null ? ` (${v.inventory})` : ''}
                            </span>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Colour images preview */}
                {Object.keys(safeColorImages).length > 0 && (
                  <div>
                    <div style={{ fontSize: '0.6rem', fontFamily: 'monospace', textTransform: 'uppercase', letterSpacing: '0.14em', color: '#555', marginBottom: '8px' }}>Colour Images</div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                      {Object.entries(safeColorImages).flatMap(([color, urls]) => {
                        const urlsArr = Array.isArray(urls) ? urls : typeof urls === 'string' ? [urls] : [];
                        return urlsArr.map((url, i) => (
                          <div key={`${color}-${i}`} style={{ position: 'relative', width: '72px', height: '90px', borderRadius: '4px', overflow: 'hidden', border: '1px solid rgba(255,255,255,0.07)', flexShrink: 0 }}>
                            <Image src={url} alt={`${color} ${i + 1}`} fill style={{ objectFit: 'cover' }} sizes="72px" />
                          </div>
                        ));
                      })}
                    </div>
                  </div>
                )}

                {/* Product ID / slug row */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', paddingTop: 'var(--space-3)', borderTop: '1px solid rgba(255,255,255,0.05)' }}>
                  {[['ID', p.id], ['Slug', p.slug]].map(([label, val]) => (
                    <div key={label}>
                      <div style={{ fontSize: '0.6rem', fontFamily: 'monospace', textTransform: 'uppercase', letterSpacing: '0.1em', color: '#555', marginBottom: '2px' }}>{label}</div>
                      <div style={{ fontFamily: 'monospace', fontSize: '0.78rem', color: '#666' }}>{val}</div>
                    </div>
                  ))}
                </div>

                {/* Actions footer */}
                <div className={styles.detailFooterActions}>
                  <a
                    href={`/products/${encodeURIComponent(p.slug || p.id)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={`${styles.cardActionButton} ${styles.cardActionLive}`}
                    style={{ textDecoration: 'none', width: 'auto' }}
                  >
                    <span className={styles.actionIcon}>↗</span> View live
                  </a>
                  <button
                    type="button"
                    className={`${styles.cardActionButton} ${styles.cardActionEdit}`}
                    style={{ width: 'auto' }}
                    onClick={() => { setDetailProduct(null); openEditProduct(p); }}
                  >
                    <span className={styles.actionIcon}>✎</span> Edit / Update
                  </button>
                  <button
                    type="button"
                    className={styles.saveButton}
                    onClick={handlePrintDetail}
                    style={{ padding: '8px 16px', fontSize: '0.75rem' }}
                  >
                    ⎙ Print / Screenshot
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Product Creation / Edition Modal */}
      {showProductModal && (
        <div className={styles.modalOverlay}>
          <div className={styles.modalContent} role="dialog" aria-modal="true" aria-labelledby="product-editor-title">
            <div className={styles.modalHeader}>
              <h3 className={styles.modalTitle} id="product-editor-title">{productForm.id ? 'Modify Product' : 'Add New Product'}</h3>
              <button aria-label="Close product editor" className={styles.closeButton} onClick={() => setShowProductModal(false)} type="button">&times;</button>
            </div>
            
            <form onSubmit={handleProductSubmit} className={styles.form}>
              <div className={styles.formGrid}>
                {/* Visibility — whether the product is on the public site at all */}
                <div className={`${styles.field} ${styles.formGridFull}`}>
                  <label className={styles.fieldLabel}>Visibility</label>
                  <div className={styles.segmented}>
                    <button
                      className={`${styles.segment} ${
                        productForm.visibility === 'visible' ? styles.segmentActivePaid : ''
                      }`}
                      onClick={() => setProductForm((p) => ({ ...p, visibility: 'visible' }))}
                      type="button"
                    >
                      👁 Visible
                    </button>
                    <button
                      className={`${styles.segment} ${
                        productForm.visibility === 'hidden' ? styles.segmentActiveHidden : ''
                      }`}
                      onClick={() => setProductForm((p) => ({ ...p, visibility: 'hidden' }))}
                      type="button"
                    >
                      ⊘ Hidden
                    </button>
                  </div>
                  <p
                    className={`${styles.hint} ${
                      productForm.visibility === 'hidden' ? styles.hintWarn : styles.hintOk
                    }`}
                  >
                    {productForm.visibility === 'hidden'
                      ? 'Completely off the website — gone from the shop, search, the homepage and Google, and its page returns “not found”. It stays here in full, so showing it again brings back the photos, sizes and stock exactly as they are.'
                      : 'Live on the website. Sizes marked “Out of stock” below still show as sold out — hide the product only when you want it gone from the site entirely.'}
                  </p>
                </div>

                {/* Wholesale — buy N or more, pay less per piece */}
                <div className={`${styles.field} ${styles.formGridFull}`}>
                  <label className={styles.fieldLabel}>Wholesale / Bulk Price</label>
                  <div className={styles.segmented}>
                    <button
                      className={`${styles.segment} ${
                        !productForm.wholesaleEnabled ? styles.segmentActive : ''
                      }`}
                      onClick={() => setProductForm((p) => ({ ...p, wholesaleEnabled: false }))}
                      type="button"
                    >
                      Off
                    </button>
                    <button
                      className={`${styles.segment} ${
                        productForm.wholesaleEnabled ? styles.segmentActivePaid : ''
                      }`}
                      onClick={() => setProductForm((p) => ({ ...p, wholesaleEnabled: true }))}
                      type="button"
                    >
                      ✓ On
                    </button>
                  </div>

                  {productForm.wholesaleEnabled && (
                    <div style={{ marginTop: 'var(--space-3)' }}>
                      <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                        <span className={styles.fieldLabel} style={{ margin: 0 }}>From</span>
                        <input
                          className={styles.input}
                          min="2"
                          onChange={(e) =>
                            setProductForm((p) => ({ ...p, wholesaleMinQuantity: e.target.value }))
                          }
                          placeholder="5"
                          step="1"
                          style={{ width: '90px' }}
                          type="number"
                          value={productForm.wholesaleMinQuantity}
                        />
                        <span className={styles.fieldLabel} style={{ margin: 0 }}>pieces · each costs GH₵</span>
                        <input
                          className={styles.input}
                          min="0"
                          onChange={(e) =>
                            setProductForm((p) => ({ ...p, wholesalePrice: e.target.value }))
                          }
                          placeholder="200"
                          step="0.01"
                          style={{ width: '120px' }}
                          type="number"
                          value={productForm.wholesalePrice}
                        />
                      </div>

                      {/* The preview is the whole safety net: the merchant reads
                          the deal back in the customer's words before saving. */}
                      {(() => {
                        const base = Number(productForm.price);
                        const min = Number(productForm.wholesaleMinQuantity);
                        const unit = Number(productForm.wholesalePrice);

                        if (!productForm.price) {
                          return <p className={`${styles.hint} ${styles.hintWarn}`}>Set the normal price first.</p>;
                        }
                        if (!productForm.wholesaleMinQuantity || !productForm.wholesalePrice) {
                          return <p className={styles.hint}>Fill both boxes to see the deal.</p>;
                        }
                        if (!Number.isFinite(min) || min < 2) {
                          return (
                            <p className={`${styles.hint} ${styles.hintWarn}`}>
                              ⚠ The trigger must be 2 pieces or more — 1 would just be a lower price.
                            </p>
                          );
                        }
                        if (!Number.isFinite(unit) || unit <= 0) {
                          return <p className={`${styles.hint} ${styles.hintWarn}`}>⚠ Enter a wholesale price above zero.</p>;
                        }
                        if (unit >= base) {
                          return (
                            <p className={`${styles.hint} ${styles.hintWarn}`}>
                              ⚠ GH₵{unit.toFixed(2)} is not below the normal GH₵{base.toFixed(2)} — bulk buyers
                              would pay the same or more. Lower it, or turn wholesale off.
                            </p>
                          );
                        }

                        const saving = base - unit;
                        const percent = Math.round((saving / base) * 100);

                        return (
                          <p className={`${styles.hint} ${styles.hintOk}`}>
                            ✓ Customers see: <strong>“Buy {min}+ and pay GH₵{unit.toFixed(2)} each”</strong>
                            <br />
                            Saves them GH₵{saving.toFixed(2)} per piece ({percent}% off) · {min} pieces ={' '}
                            GH₵{(unit * min).toFixed(2)} instead of GH₵{(base * min).toFixed(2)}
                            <br />
                            Any mix of sizes and colours of this product counts toward the {min}.
                          </p>
                        );
                      })()}
                    </div>
                  )}
                </div>

                {/* Product Name */}
                <div className={styles.field}>
                  <label className={styles.fieldLabel} htmlFor="product-name">Product Name *</label>
                  <input 
                    id="product-name"
                    type="text" 
                    required 
                    className={styles.input}
                    placeholder="e.g. Cobalt Utility Vest"
                    value={productForm.name}
                    onChange={(e) => setProductForm((p) => ({ ...p, name: e.target.value }))}
                  />
                </div>

                {/* Price */}
                <div className={styles.field}>
                  <label className={styles.fieldLabel} htmlFor="product-price">Price (GH₵ GHS) *</label>
                  <input 
                    id="product-price"
                    type="number" 
                    required 
                    className={styles.input}
                    placeholder="128"
                    value={productForm.price}
                    onChange={(e) => setProductForm((p) => ({ ...p, price: e.target.value }))}
                  />
                </div>

                {/* Product Unique ID */}
                <details className={`${styles.advancedDetails} ${styles.formGridFull}`}>
                  <summary>Advanced product settings <span>SKU and URL</span></summary>
                  <div className={styles.advancedGrid}>
                    <div className={styles.field}>
                      <label className={styles.fieldLabel} htmlFor="product-sku">Unique ID (SKU base)</label>
                      <input id="product-sku" type="text" className={styles.input} placeholder="Automatic if blank" disabled={Boolean(productForm.id)} value={productForm.id} onChange={(e) => setProductForm((p) => ({ ...p, id: e.target.value }))} />
                    </div>
                    <div className={styles.field}>
                      <label className={styles.fieldLabel} htmlFor="product-slug">URL Slug</label>
                      <input id="product-slug" type="text" className={styles.input} placeholder="Automatic if blank" value={productForm.slug} onChange={(e) => setProductForm((p) => ({ ...p, slug: e.target.value }))} />
                    </div>
                  </div>
                </details>

                {/* Category */}
                <div className={styles.field}>
                  <label className={styles.fieldLabel} htmlFor="product-category">Product Category *</label>
                  <input 
                    id="product-category"
                    type="text" 
                    required 
                    className={styles.input}
                    placeholder="e.g. Hoodies, Tops, Accessories..."
                    value={productForm.category}
                    onChange={(e) => setProductForm((p) => ({ ...p, category: e.target.value }))}
                  />
                </div>



                {/* Card Image: the photo shown on the shop card before the product is opened */}
                <div className={`${styles.field} ${styles.formGridFull}`}>
                  <label className={styles.fieldLabel}>Card Image *</label>
                  <p className={styles.coverHint}>
                    The photo customers see on the shop card before they open the product. Pick any photo below,
                    from any colour variant, or upload a separate one.
                  </p>
                  {cardImage ? (
                    <div className={styles.coverChooser}>
                      <div className={styles.uploadedPreview}>
                        <Image
                          src={cardImage}
                          alt="Card image preview"
                          fill
                          className={styles.previewImage}
                        />
                        {cardImage === standaloneCoverImage && (
                          <button
                            type="button"
                            aria-label="Remove the separately uploaded card image"
                            className={styles.removeImage}
                            onClick={() => {
                              setStandaloneCoverImage('');
                              setProductForm((p) => ({ ...p, image: '' }));
                            }}
                          >
                            &times;
                          </button>
                        )}
                      </div>

                      <div className={styles.coverOptions} role="group" aria-label="Choose the card image">
                        {cardImageOptions.map((url, optionIndex) => {
                          const source =
                            url === standaloneCoverImage
                              ? 'Separate upload'
                              : colorVariants.find((variant) => variant.imageUrls.includes(url))?.colorName || 'Variant photo';
                          const isSelected = url === cardImage;
                          return (
                            <button
                              key={url}
                              type="button"
                              aria-pressed={isSelected}
                              aria-label={`Use ${source} photo ${optionIndex + 1} on the card`}
                              className={`${styles.coverOption} ${isSelected ? styles.coverOptionActive : ''}`}
                              onClick={() => setProductForm((p) => ({ ...p, image: url }))}
                              title={source}
                            >
                              <img src={url} alt="" />
                              <span className={styles.coverOptionLabel}>{isSelected ? 'On card' : source}</span>
                            </button>
                          );
                        })}
                        <button
                          type="button"
                          className={`${styles.coverOption} ${styles.coverUpload}`}
                          onClick={() => {
                            setUploadingImageField('product');
                            fileInputRef.current?.click();
                          }}
                        >
                          <span aria-hidden="true">☁</span>
                          <span>{uploadingImageField === 'product' ? 'Uploading…' : standaloneCoverImage ? 'Replace upload' : 'Upload separate'}</span>
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div 
                      className={styles.uploadArea}
                      onClick={() => {
                        setUploadingImageField('product');
                        fileInputRef.current?.click();
                      }}
                    >
                      <span className={styles.uploadIcon}>☁</span>
                      <span className={styles.uploadText}>
                        {uploadingImageField === 'product' ? 'Securely Uploading to Cloudinary...' : 'Click to Upload Image to Cloudinary'}
                      </span>
                      <span className={styles.coverHint}>
                        Or add photos to a colour variant below, then pick one here.
                      </span>
                    </div>
                  )}
                </div>

                {/* Default Sizes */}
                <div className={styles.field}>
                  <label className={styles.fieldLabel}>Default Sizes for New Color Variants</label>
                  <input 
                    type="text" 
                    className={styles.input}
                    placeholder="S, M, L, XL, XXL"
                    value={productForm.sizes}
                    onChange={(e) => setProductForm((p) => ({ ...p, sizes: e.target.value }))}
                  />
                </div>

                {/* Dynamic Product Color Variants (By Images) */}
                <div className={`${styles.field} ${styles.formGridFull}`} style={{ borderTop: '1px solid var(--color-border)', paddingTop: 'var(--space-5)', marginTop: 'var(--space-3)' }}>
                  <label className={styles.fieldLabel} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 'var(--space-3)' }}>
                    <span style={{ fontSize: '0.85rem', fontWeight: 'bold', textTransform: 'uppercase', letterSpacing: '0.05em', color: '#fff' }}>Product Color Variants (By Images) *</span>
                    <button
                      type="button"
                      className={styles.saveButton}
                      style={{ height: '32px', padding: '0 var(--space-3)', fontSize: '0.75rem', margin: 0 }}
                      onClick={() => {
                        const baseSizes = productForm.sizes.split(',').map((size) => size.trim()).filter(Boolean);
                        setColorVariants(prev => [...prev, { colorName: 'New Color', imageUrls: [], sizes: createSizeRows(baseSizes.length ? baseSizes : undefined) }]);
                      }}
                    >
                      + Add Color Image Variant
                    </button>
                  </label>
                  
                  {colorVariants.length === 0 ? (
                    <div style={{ textAlign: 'center', padding: 'var(--space-6)', border: '1px dashed var(--color-border)', borderRadius: 'var(--radius-md)', color: '#666', fontSize: '0.8rem' }}>
                      No color variants added yet. Click &quot;+ Add Color Image Variant&quot; to start!
                    </div>
                  ) : (
                    <div style={{ display: 'grid', gap: 'var(--space-4)' }}>
                      {colorVariants.map((variant, index) => (
                        <div 
                          key={index} 
                          style={{ 
                            background: 'var(--color-surface)', 
                            border: '1px solid var(--color-border)', 
                            borderRadius: 'var(--radius-md)', 
                            padding: 'var(--space-4)',
                            display: 'grid',
                            gap: 'var(--space-3)'
                          }}
                        >
                          <div style={{ display: 'flex', gap: 'var(--space-3)', alignItems: 'center', justifyContent: 'space-between' }}>
                            <div style={{ flex: 1, display: 'flex', gap: 'var(--space-2)', alignItems: 'center' }}>
                              <span style={{ fontSize: '0.8rem', fontWeight: 600, color: '#aaa' }}>#{index + 1} Color:</span>
                              <input 
                                type="text"
                                required
                                placeholder="e.g. Midnight Black, Pearl White..."
                                className={styles.input}
                                style={{ height: '36px', maxWidth: '240px', margin: 0 }}
                                value={variant.colorName}
                                onChange={(e) => {
                                  setColorVariants(prev => {
                                    const next = [...prev];
                                    next[index] = { ...next[index], colorName: e.target.value };
                                    return next;
                                  });
                                }}
                              />
                            </div>
                            <button
                              type="button"
                              style={{ 
                                background: 'rgba(239, 68, 68, 0.1)', 
                                color: '#ef4444', 
                                border: '1px solid rgba(239, 68, 68, 0.2)', 
                                padding: '4px 10px', 
                                fontSize: '0.75rem', 
                                borderRadius: '4px',
                                cursor: 'pointer'
                              }}
                              onClick={() => setColorVariants(prev => prev.filter((_, i) => i !== index))}
                            >
                              Remove Variant
                            </button>
                          </div>

                          <div className={styles.variantInventory}>
                            <div className={styles.variantInventoryHeader}>
                              <div>
                                <strong>Sizes for {variant.colorName || `variant ${index + 1}`}</strong>
                                <span>
                                  Only these sizes appear when this color is selected. Qty is optional — leave blank for open stock, or enter a number to track pieces.
                                </span>
                              </div>
                              <button type="button" className={styles.editButton} onClick={() => addSizeToVariant(index)}>
                                + Add Size
                              </button>
                            </div>

                            <div className={styles.sizeRows}>
                              {variant.sizes.map((sizeRow, sizeIndex) => (
                                <div className={styles.sizeRow} key={`${index}-${sizeIndex}`}>
                                  <input
                                    aria-label="Size name"
                                    className={styles.input}
                                    placeholder="Size"
                                    required
                                    value={sizeRow.size}
                                    onChange={(e) => updateVariantSize(index, sizeIndex, { size: e.target.value })}
                                  />
                                  <select
                                    aria-label="Stock status"
                                    className={styles.select}
                                    value={sizeRow.stockStatus}
                                    onChange={(e) => updateVariantSize(index, sizeIndex, { stockStatus: e.target.value as AdminStockStatus })}
                                  >
                                    <option value="in_stock">In stock</option>
                                    <option value="out_of_stock">Out of stock</option>
                                  </select>
                                  <input
                                    aria-label="Optional stock amount"
                                    className={styles.input}
                                    min="0"
                                    placeholder="Qty optional"
                                    type="number"
                                    value={sizeRow.stockQuantity}
                                    onChange={(e) => updateVariantSize(index, sizeIndex, { stockQuantity: e.target.value })}
                                  />
                                  <button
                                    type="button"
                                    className={styles.dangerButton}
                                    onClick={() => updateColorVariant(index, {
                                      sizes: variant.sizes.filter((_, i) => i !== sizeIndex)
                                    })}
                                  >
                                    Remove
                                  </button>
                                </div>
                              ))}
                            </div>
                          </div>

                          {/* Images grid for this variant */}
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)', alignItems: 'center' }}>
                            {variant.imageUrls.map((url, imgIndex) => (
                              <div 
                                key={imgIndex} 
                                style={{ 
                                  position: 'relative', 
                                  width: '64px', 
                                  height: '64px', 
                                  borderRadius: 'var(--radius-sm)', 
                                  overflow: 'hidden',
                                  border: url === cardImage ? '2px solid var(--color-red, #d72638)' : '1px solid var(--color-border)'
                                }}
                                title={url === cardImage ? 'Shown on the shop card' : undefined}
                              >
                                <img src={url} alt={variant.colorName} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                                <button
                                  type="button"
                                  style={{
                                    position: 'absolute',
                                    top: 2,
                                    right: 2,
                                    background: 'rgba(0,0,0,0.7)',
                                    color: '#fff',
                                    border: 'none',
                                    borderRadius: '50%',
                                    width: '16px',
                                    height: '16px',
                                    fontSize: '10px',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    cursor: 'pointer'
                                  }}
                                  onClick={() => {
                                    setColorVariants(prev => {
                                      const next = [...prev];
                                      next[index] = {
                                        ...next[index],
                                        imageUrls: next[index].imageUrls.filter((_, i) => i !== imgIndex)
                                      };
                                      return next;
                                    });
                                  }}
                                >
                                  &times;
                                </button>
                              </div>
                            ))}
                            
                            {/* Upload button for this specific variant */}
                            <div
                              className={styles.uploadArea}
                              style={{ 
                                width: '64px', 
                                height: '64px', 
                                padding: 0, 
                                display: 'flex', 
                                flexDirection: 'column', 
                                justifyContent: 'center', 
                                alignItems: 'center',
                                margin: 0,
                                cursor: 'pointer'
                              }}
                              onClick={() => {
                                setActiveVariantUploadIndex(index);
                                variantFileInputRef.current?.click();
                              }}
                            >
                              <span style={{ fontSize: '1rem', color: '#888' }}>☁</span>
                              <span style={{ fontSize: '9px', color: '#666', marginTop: 2 }}>Upload</span>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>


                {/* Description */}
                <div className={`${styles.field} ${styles.formGridFull}`}>
                  <label className={styles.fieldLabel}>Short Overview Description</label>
                  <textarea 
                    className={styles.textarea}
                    placeholder="A boxy, heavy utility piece styled for daily wear..."
                    value={productForm.description}
                    onChange={(e) => setProductForm((p) => ({ ...p, description: e.target.value }))}
                  />
                </div>

                {/* Materials & Fit */}
                <div className={`${styles.field} ${styles.formGridFull}`}>
                  <label className={styles.fieldLabel}>Material Composition</label>
                  <input 
                    type="text" 
                    className={styles.input}
                    value={productForm.material}
                    onChange={(e) => setProductForm((p) => ({ ...p, material: e.target.value }))}
                  />
                </div>
              </div>

              <div className={styles.formActions}>
                <button type="button" className={styles.cancelButton} onClick={() => setShowProductModal(false)}>
                  Cancel
                </button>
                <button type="submit" className={styles.saveButton} disabled={!cardImage}>
                  {isDbConnected ? (productForm.id ? 'Save Live' : 'Create Live') : (productForm.id ? 'Update Sandbox' : 'Create Sandbox')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}


    </div>
  );
}
