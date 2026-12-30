import { formatCurrency } from '@/lib/format';
import { describeDelivery, FREE_STATION_DELIVERY_LABEL, OUTSIDE_ACCRA_STATION_DELIVERY_LABEL, STORE_PICKUP_LABEL, URGENT_STATION_DELIVERY_LABEL, usesRelay } from '@/lib/delivery';
import type { Order } from '@/types/product';

/** The printed order slip. Its layout and sizes are the shop's own: change only what is asked for. */

const BRAND_PHONE = '+233 55 805 8348';
const BRAND_URL = 'https://redoxdesignx.com';

/** Escape user-supplied text before it lands in the print document's markup. */
export function escapeHtml(value: unknown): string {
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

/** "24 Dec 2026": the day the order was placed, on Ghana time whatever the device clock says. */
const slipDateFormatter = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Accra', day: 'numeric', month: 'short', year: 'numeric' });

function formatSlipDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : slipDateFormatter.format(date);
}

// A slip is only as good as its number: an unconfirmed checkout says so plainly.
const refOf = (order: Order): string => (order.orderNumber ? `#${order.orderNumber}` : 'UNCONFIRMED');

/** Self-contained, white, print-ready slips: one order to a piece of paper. */
export function buildSlipsHtml(orders: Order[], origin: string): string {
  const many = orders.length > 1;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${many ? `${orders.length} orders` : `Order ${escapeHtml(refOf(orders[0]!))}`} — RedoxDesignx</title>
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
    @page { size: 80mm 130mm; margin: 0; }${many ? '\n    .sheet + .sheet { break-before: page; }' : ''}
  }
</style>
</head>
<body>
${orders.map((order) => slip(order, origin)).join('\n')}
</body>
</html>`;
}

function slip(order: Order, origin: string): string {
  const ref = refOf(order);
  // The slip says when the order was placed. Payment and status are left off: they change after printing.
  const placedOn = formatSlipDate(order.createdAt);
  const logoSrc = `${origin}/assets/icons/redoxlogo.png`;

  return `  <div class="sheet">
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
  </div>`;
}
