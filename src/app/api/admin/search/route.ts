import { NextResponse } from 'next/server';
import { requireStaff } from '@/lib/admin-auth';
import { listOrders } from '@/lib/admin-orders-db';
import { listAdminProducts } from '@/lib/admin-products-db';
import { cedis } from '@/lib/activity';
import { getProductStockSummary } from '@/lib/inventory';
import type { QuickOrder } from '@/lib/order-steps';
import { can, canAny } from '@/lib/staff-permissions';

export const dynamic = 'force-dynamic';

export interface SearchHit {
  id: string;
  href: string;
  title: string;
  detail: string;
  photo: string | null;
  /** What can be done with an order straight from here. */
  quick?: QuickOrder | null;
}
export interface SearchHits {
  orders: SearchHit[];
  products: SearchHit[];
}

const plain = (value: string) => value.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

/** One box that finds orders and products, but only what this person may open. */
export async function GET(request: Request) {
  const auth = await requireStaff();
  if ('response' in auth) return auth.response;
  const q = (new URL(request.url).searchParams.get('q') || '').trim().slice(0, 100);
  if (q.length < 2) return NextResponse.json({ orders: [], products: [] } satisfies SearchHits);
  try {
    const words = plain(q).split(/\s+/);
    const [orders, products] = await Promise.all([
      can(auth.staff, 'orders_view') ? listOrders({ q }) : null,
      canAny(auth.staff, ['products_add', 'products_edit', 'products_publish', 'shop_look']) ? listAdminProducts() : []
    ]);
    const hits: SearchHits = {
      orders: (orders?.rows ?? []).slice(0, 8).map((row) => ({
        id: String(row.id), href: `/admin/orders/${row.id}`, title: `${row.number ?? 'Not paid'} · ${row.customer}`, detail: `${cedis(row.total)} · ${row.step.label} · ${row.what}`, photo: row.photo, quick: row.quick
      })),
      products: products
        .filter(({ product }) => { const text = plain(`${product.name} ${product.category} ${product.colors.join(' ')} ${product.slug}`); return words.every((word) => text.includes(word)); })
        .slice(0, 8)
        .map(({ product }) => ({
          id: product.id, href: `/admin/products/${encodeURIComponent(product.id)}`, title: product.name.trim(),
          detail: `${cedis(product.price)} · ${product.visibility === 'hidden' ? 'Hidden' : getProductStockSummary(product).isSoldOut ? 'Sold out' : 'In the shop'}`, photo: product.image || null
        }))
    };
    return NextResponse.json(hits, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('[admin] Search failed:', error);
    return NextResponse.json({ error: 'The search did not work. Try again.' }, { status: 503 });
  }
}
