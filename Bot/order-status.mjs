// Order status by order number. Whoever sends an RD number gets that order's
// status, whatever WhatsApp number they write from (a friend checking for
// someone, a second phone, the person who paid). What they see is what the
// website's public tracking page shows for the same number: status, payment,
// items, delivery type and total. Never the customer's name, phone, email or
// address.

// "RD-1042", "rd 1042", "#RD1042", "RD#1042", "Order number: RD-1042", "order no. 1042", "order #1042".
const REF = /(?:\bRD\s*[-#:.]?\s*|\border\s*(?:number|no\.?|num|#|id|ref(?:erence)?)\s*(?:is\s*)?[:#.-]?\s*(?:RD\s*[-#:.]?\s*)?)(\d{1,9})\b/i;
// Just the number, when we have asked for it.
const BARE = /^#?\s*(\d{1,7})[.!\s]*$/;

/** The order number in a message (1042 for "RD-1042"), or null. A bare number counts only when we asked for one. */
export function orderNumberIn(text, { asked = false } = {}) {
  const t = String(text || '');
  const m = REF.exec(t) || (asked ? BARE.exec(t.trim()) : null);
  const n = m ? Number(m[1]) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

// Asking about an order, with or without its number.
export const TRACK_WORDS = /\b(?:track(?:ing)?|order status|status of (?:my|the|our|an?) order|check (?:on )?(?:my|the|our|an?) order|where(?:'?s| is) (?:my|the|our) (?:order|package|parcel)|has (?:my|the) order (?:been )?(?:shipped|sent|delivered)|is my order (?:ready|on the way|shipped|delivered))\b/i;

// Sizes like "Qty" or "One size" on caps say nothing to the customer.
const PLACEHOLDER = /^(?:qty|quantity|n\/?a|none|-+|one ?size|os|default|standard)$/i;
const PICKUP = new Set(['store-pickup', 'relay-pickup']);
const DELIVERY = { 'store-pickup': 'Pick up at our store', 'relay-pickup': 'Pickup point', standard: 'Free delivery to station', urgent: 'Urgent delivery to station', station: 'Station delivery', relay: 'Relay delivery', location: 'Delivery' };

function stage(status, pickup) {
  switch (status) {
    case 'Awaiting Payment': return 'waiting for payment';
    case 'Pending': return 'received ✅ We’ll start preparing it soon';
    case 'Processing': return 'being prepared 🧵';
    case 'Shipped': return pickup ? 'ready to collect 🛍️' : 'on its way 🚚';
    case 'Delivered': return pickup ? 'collected ✅' : 'delivered ✅';
    case 'Cancelled': return 'cancelled';
    case 'Payment Failed': return 'not paid (the payment didn’t go through)';
    default: return String(status || 'being processed').toLowerCase();
  }
}

function payment(o) {
  if (o.paymentStatus === 'paid') return 'Paid';
  if (o.paymentStatus === 'refunded') return 'Refunded';
  if (o.paymentStatus === 'failed' || o.paymentStatus === 'abandoned') return 'Not completed';
  if (o.paymentStatus === 'unpaid' && /^(?:COD|CASH)$/i.test(o.paymentMethod || '')) return 'Pay on delivery';
  return 'Awaiting confirmation';
}

const money = value => {
  const n = Number(value);
  return Number.isFinite(n) ? 'GHS ' + (Number.isInteger(n) ? n : n.toFixed(2)) : '';
};

/** The status message for an order (a receipt from the website's bot route). Public fields only. */
export function orderStatusText(o, number, trackUrl) {
  const ref = 'RD-' + number;
  const pickup = PICKUP.has(o.deliveryMethod);
  const line = (name, color, size) => {
    const details = [color, size].map(v => String(v || '').trim()).filter(v => v && !PLACEHOLDER.test(v));
    return String(name || '').trim().replace(/\s+/g, ' ') + (details.length ? ` (${details.join(', ')})` : '');
  };
  const items = (o.items || []).slice(0, 6).map(i => `${i.quantity} × ${line(i.productName, i.color, i.size)}`);
  if (!items.length && o.productName) items.push(line(o.productName, o.selectedColor, o.selectedSize));
  if ((o.items || []).length > 6) items.push(`and ${o.items.length - 6} more`);
  for (const e of (o.extras || []).slice(0, 3)) if (e?.name || e?.label) items.push(String(e.name || e.label));
  const delivery = DELIVERY[o.deliveryMethod];
  return [
    `Order ${ref} is ${stage(o.status, pickup)}`,
    ...items,
    ...(delivery ? [delivery + (o.deliveryMethod === 'store-pickup' || !Number(o.deliveryFee) ? '' : ': ' + money(o.deliveryFee))] : []),
    'Payment: ' + payment(o),
    ...(money(o.price) ? ['Total: ' + money(o.price)] : []),
    ...(trackUrl ? ['Track it live: ' + trackUrl] : []),
  ].join('\n');
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

/**
 * Look the order up on the website, a few times if the website hiccups.
 * Returns { text } with the status, { missing: true } when no order has that
 * number, or { failed: true } when the website could not be reached.
 */
export async function lookUpOrder(number, { request, config, attempts = 3, pause = 1500 } = {}) {
  let trackUrl = '';
  try { trackUrl = new URL('/track-order?ref=RD-' + number, config?.storeUrl).href; } catch { /* no link */ }
  for (let attempt = 1; ; attempt++) {
    try {
      const { order } = await request(config, '/api/integrations/orders?reference=RD-' + number);
      // Only confirmed orders have a public number (RD-…), and it is never the internal row id.
      const own = Number(String(order?.orderNumber || '').replace(/^#?RD-/i, ''));
      if (!order || own !== number) return { missing: true };
      return { text: orderStatusText(order, number, trackUrl), order };
    } catch (error) {
      if (error?.status === 404 || /not found/i.test(error?.message || '')) return { missing: true };
      if (attempt >= attempts || error?.code === 'STORE_AUTH') return { failed: true, error };
      await sleep(pause * attempt);
    }
  }
}
