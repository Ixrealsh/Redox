import { revalidatePath } from 'next/cache';
import { authorizeBot } from '@/lib/bot-integration';
import { getDbOrderByNumber, getDbOrderStats, getDbRecentOrders, getVisibleDbProducts, setDbVariantInventory } from '@/lib/catalog-db';
import { revenueWindow, type RevenueRange } from '@/lib/admin-metrics';
import { applyOrderStatus } from '@/lib/order-status';
import { getShopInsights } from '@/lib/bot-insights';
import { ORDER_STATUSES } from '@/types/product';
import { TELEGRAM_BOT } from '@/lib/activity';
import { recordActivity } from '@/lib/activity-db';
import { stepOf } from '@/lib/order-steps';

export const dynamic = 'force-dynamic';

// Admin tools for the Telegram bot. Only the admins' Telegram accounts reach these
// (the bot checks TELEGRAM_ADMIN_IDS), and every change needs a Confirm press there.
const RANGES: Record<string, RevenueRange> = { today: 'today', week: 'week', last30: 'last30', month: 'last30', all: 'allTime' };
const LOW_STOCK = 3;
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

export async function GET(request: Request) {
  const denied = authorizeBot(request); if (denied) return denied;
  const params = new URL(request.url).searchParams;
  // What the shop's paid orders say (best sellers, sizes, colours): the bot studies this daily.
  if (params.get('view') === 'insights') {
    try { return reply({ insights: await getShopInsights(90) }); }
    catch { return reply({ error: 'Order insights are unavailable right now.' }, 503); }
  }
  const rangeName = params.get('range') || 'today';
  const range = RANGES[rangeName];
  if (!range) return reply({ error: 'Range must be today, week, last30 or all.' }, 400);
  const since = Math.max(revenueWindow(range).start, 0);
  try {
    if (params.get('view') === 'orders') {
      const status = params.get('status') || undefined;
      if (status && !(ORDER_STATUSES as readonly string[]).includes(status)) return reply({ error: 'Unknown status.' }, 400);
      const orders = await getDbRecentOrders({ limit: Number(params.get('limit')) || 10, status, since });
      return reply({ range: rangeName, orders: orders.map(o => ({ id: o.id, orderNumber: o.orderNumber ?? null, customerName: o.customerName, status: o.status, paymentStatus: o.paymentStatus, price: o.price, createdAt: o.createdAt })) });
    }
    if (params.get('view') === 'summary') {
      const [stats, products] = await Promise.all([getDbOrderStats(since), getVisibleDbProducts()]);
      const lowStock = products.flatMap(p => p.variants
        .filter(v => typeof v.inventory === 'number' && v.inventory <= LOW_STOCK)
        .map(v => ({ name: p.name.trim(), slug: p.slug, color: v.color, size: v.size, quantity: v.inventory })))
        .sort((a, b) => Number(a.quantity) - Number(b.quantity));
      // The bot shows the most urgent ones; the full list lives in the admin panel.
      return reply({ range: rangeName, summary: { ...stats, lowStock: lowStock.slice(0, 15), lowStockTotal: lowStock.length } });
    }
    return reply({ error: 'Unknown view.' }, 400);
  } catch (error) {
    console.error('[integrations/admin] view failed:', error);
    return reply({ error: 'Store data is unavailable right now.' }, 503);
  }
}

export async function POST(request: Request) {
  const denied = authorizeBot(request); if (denied) return denied;
  const body = await request.json().catch(() => null);
  try {
    if (body?.action === 'status') {
      // The admin types the order number (RD-12), never the internal row id.
      const orderNumber = Number(String(body.orderId ?? '').replace(/^#?RD-/i, ''));
      if (!Number.isSafeInteger(orderNumber) || orderNumber <= 0) return reply({ error: 'A valid order number is required.' }, 400);
      const order = await getDbOrderByNumber(orderNumber);
      if (!order) return reply({ error: `Order RD-${orderNumber} was not found. Unconfirmed checkouts have no number yet.` }, 404);
      const result = await applyOrderStatus(order.id, String(body.status || ''));
      if (!result.ok) return reply({ error: result.error }, result.status);
      if (result.order && result.order.status !== order.status) {
        await recordActivity(TELEGRAM_BOT, { action: 'order_status', kind: 'order', targetId: order.id, targetName: `RD-${orderNumber} · ${order.customerName}`, before: { status: stepOf(order).label }, after: { status: stepOf(result.order).label } });
      }
      return reply({ message: `RD-${orderNumber}: ${result.message}`, status: result.order?.status });
    }
    if (body?.action === 'stock') {
      const quantity = Number(body.quantity);
      const slug = String(body.productSlug || '');
      const color = String(body.color || '').trim();
      const size = String(body.size || '').trim();
      if (!slug || !color || !size || !Number.isSafeInteger(quantity) || quantity < 0 || quantity > 100000) return reply({ error: 'Product, colour, size and a whole stock count are required.' }, 400);
      if (!(await setDbVariantInventory(slug, color, size, quantity))) return reply({ error: `No ${color} ${size} variant was found for ${slug}.` }, 404);
      for (const path of ['/', '/shop', `/products/${slug}`]) revalidatePath(path);
      return reply({ message: `Stock for ${slug}, ${color} ${size} is now ${quantity}.` });
    }
    return reply({ error: 'Unknown action.' }, 400);
  } catch (error) {
    console.error('[integrations/admin] change failed:', error);
    return reply({ error: 'The change could not be saved. Nothing was changed; try again.' }, 503);
  }
}
