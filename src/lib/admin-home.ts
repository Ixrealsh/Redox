import { getOrderPulse, soldLately, type OrderPulse } from '@/lib/admin-orders-db';
import { listAdminProducts } from '@/lib/admin-products-db';
import { waitingCount } from '@/lib/bot-brain';
import { getProductStockSummary } from '@/lib/inventory';
import { listOpenInvites, OWNER_NAME } from '@/lib/staff-db';
import { can, canAny, type Staff } from '@/lib/staff-permissions';
import { runningLow } from '@/lib/stock-watch';

/** What waits for this person, limited to what they can do something about. */

export interface Todo {
  key: string;
  title: string;
  detail: string;
  href: string;
  count: number;
}

export interface HomeData {
  todo: Todo[];
  orders: OrderPulse | null;
  products: { live: number; soldOut: number } | null;
}

export async function getHome(staff: Staff): Promise<HomeData> {
  const seesOrders = can(staff, 'orders_view') || can(staff, 'figures');
  const seesProducts = canAny(staff, ['products_add', 'products_edit', 'products_publish']);
  const [orders, products, chats, invites, sold] = await Promise.all([
    seesOrders ? getOrderPulse() : null,
    seesProducts ? listAdminProducts() : null,
    can(staff, 'chats') ? waitingCount().catch(() => 0) : 0,
    staff.isOwner ? listOpenInvites() : [],
    can(staff, 'products_edit') ? soldLately() : new Map()
  ]);

  const waiting = products?.filter((item) => item.approval === 'waiting') ?? [];
  const sentBack = products?.filter((item) => item.approval === 'declined' && item.createdById === staff.id) ?? [];
  const live = products?.filter((item) => item.approval === 'ok' && item.product.visibility !== 'hidden') ?? [];
  const soldOut = live.filter((item) => getProductStockSummary(item.product).isSoldOut);
  const low = live.filter((item) => !soldOut.includes(item) && runningLow(item.product, sold).length > 0);

  const todo: Array<Todo | false> = [
    // Until they do, everything they did says "Main admin".
    staff.isOwner && staff.name === OWNER_NAME && { key: 'name', title: 'Add your name', detail: 'So the team sees who did what', href: '/admin/settings', count: 1 },
    can(staff, 'orders_pack') && { key: 'pack', title: 'Orders to pack', detail: 'Paid and waiting. Print the slip and start', href: '/admin/orders?tab=pack', count: orders?.toPack ?? 0 },
    can(staff, 'orders_pack') && { key: 'rider', title: 'Riders that were not booked', detail: 'Open the order and try again', href: '/admin/orders?date=problem', count: orders?.riderProblems ?? 0 },
    can(staff, 'products_publish') && { key: 'approve', title: 'Products to approve', detail: 'Look at them, then put them in the shop', href: '/admin/products?tab=waiting', count: waiting.length },
    { key: 'fix', title: 'Your products to fix', detail: 'They were sent back with a note', href: '/admin/products?tab=waiting', count: sentBack.length },
    can(staff, 'chats') && { key: 'chats', title: 'WhatsApp chats waiting', detail: 'The bot needs a person', href: '/admin/chats', count: Number(chats) || 0 },
    can(staff, 'orders_money') && { key: 'stuck', title: 'Payments to check', detail: 'Checkouts still unpaid after an hour', href: '/admin/orders?tab=unpaid&paid=no', count: orders?.stuckPayments ?? 0 },
    can(staff, 'products_edit') && { key: 'soldout', title: 'Products sold out', detail: 'Add stock, or hide them', href: '/admin/products?tab=soldout', count: soldOut.length },
    can(staff, 'products_edit') && { key: 'low', title: 'Products running low', detail: 'Some sizes will be gone soon', href: '/admin/products?tab=low', count: low.length },
    staff.isOwner && { key: 'invites', title: 'Invites not used yet', detail: 'Remind them, or make a new link', href: '/admin/team', count: invites.length }
  ];
  return {
    todo: todo.filter((entry): entry is Todo => Boolean(entry && entry.count > 0)),
    orders,
    products: products ? { live: live.length, soldOut: soldOut.length } : null
  };
}
