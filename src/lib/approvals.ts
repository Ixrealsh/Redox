import type { ActivityRow } from '@/lib/activity';
import { listActivity } from '@/lib/activity-db';
import { listRiderPrices } from '@/lib/admin-orders-db';
import { lastDecline, listAdminProducts, type AdminProduct } from '@/lib/admin-products-db';
import { listInbox, listNotes, needsGoAhead } from '@/lib/bot-brain';
import { moneyOf } from '@/lib/order-steps';
import { can, type Staff } from '@/lib/staff-permissions';

/** Everything that waits for someone's OK, in one place, limited to what this person may decide. */

export interface WaitingProduct {
  id: string;
  name: string;
  kind: string;
  price: number;
  wholesale: { from: number; price: number } | null;
  about: string;
  photos: string[];
  colours: { name: string; hex: string; sizes: { size: string; stock: number | null }[] }[];
  by: string;
  at: string;
  /** What was asked for last time, when it comes back fixed. */
  asked: { by: string; reason: string } | null;
}

export interface WaitingPrice {
  orderId: number;
  number: string;
  customer: string;
  area: string;
  point: boolean;
  paid: number;
  price: number;
  money: string;
}

export interface Approvals {
  products: WaitingProduct[];
  /** Sent back, and not fixed yet. */
  sentBack: { id: string; name: string; photo: string | null; by: string; reason: string }[];
  prices: WaitingPrice[];
  chats: { id: number; title: string; who: string; at: string; paid: boolean }[];
  answers: { id: number; topic: string; content: string; pinned: boolean }[];
  lately: ActivityRow[];
}

const asWaiting = async ({ product, createdBy, createdAt, updatedAt }: AdminProduct): Promise<WaitingProduct> => ({
  id: product.id,
  name: product.name.trim(),
  kind: product.category,
  price: product.price,
  wholesale: product.wholesale ? { from: product.wholesale.minQuantity, price: product.wholesale.unitPrice } : null,
  about: product.description.trim(),
  photos: [...new Set([product.image, ...Object.values(product.colorImages ?? {}).flat(), product.secondaryImage])].filter(Boolean).slice(0, 8),
  colours: product.colors.map((name) => ({
    name, hex: product.colorHex[name] ?? '',
    sizes: product.variants.filter((variant) => variant.color === name).map((variant) => ({ size: variant.size, stock: variant.stockStatus === 'out_of_stock' ? 0 : variant.inventory ?? null }))
  })),
  by: createdBy ?? 'Someone',
  at: updatedAt ?? createdAt,
  asked: await lastDecline(product.id)
});

export async function getApprovals(staff: Staff): Promise<Approvals> {
  const decides = can(staff, 'products_publish');
  const chats = can(staff, 'chats');
  // The bot keeps its own tables. When they are not there, everything else still shows.
  const [products, prices, inbox, notes, lately] = await Promise.all([
    decides ? listAdminProducts() : [],
    can(staff, 'orders_pack') ? listRiderPrices() : [],
    chats ? listInbox().catch(() => []) : [],
    chats ? listNotes().catch(() => []) : [],
    decides ? listActivity({ actions: ['product_approved', 'product_declined'], limit: 6 }) : { rows: [] }
  ]);
  // Whoever has waited longest comes first.
  const waiting = products.filter((item) => item.approval === 'waiting').sort((a, b) => Date.parse(a.updatedAt ?? a.createdAt) - Date.parse(b.updatedAt ?? b.createdAt));
  const back = products.filter((item) => item.approval === 'declined');
  return {
    products: await Promise.all(waiting.map(asWaiting)),
    sentBack: await Promise.all(back.map(async (item) => ({ id: item.product.id, name: item.product.name.trim(), photo: item.product.image || null, by: item.createdBy ?? 'Someone', reason: (await lastDecline(item.product.id))?.reason ?? '' }))),
    prices: prices.map((order) => ({
      orderId: order.id, number: order.orderNumber ?? 'No number', customer: order.customerName || 'Walk-in customer',
      area: order.relay?.pickup?.name ?? order.relay?.area ?? order.shippingCity, point: Boolean(order.relay?.pickup), paid: order.relay?.quotedPrice ?? 0, price: order.relay?.newPrice ?? 0, money: moneyOf(order).label
    })),
    chats: inbox.filter(needsGoAhead).map((item) => ({ id: item.id, title: item.title, who: item.name || 'A customer', at: new Date(item.updated).toISOString(), paid: item.stage === 'payment_claimed' })),
    answers: notes.filter((note) => note.source === 'suggested').map(({ id, topic, content, pinned }) => ({ id, topic, content, pinned })),
    lately: lately.rows
  };
}
