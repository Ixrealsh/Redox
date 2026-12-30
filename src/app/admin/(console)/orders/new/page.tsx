import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getAdminOrder, soldLately } from '@/lib/admin-orders-db';
import { staffPage } from '@/lib/admin-page';
import { listAdminProducts } from '@/lib/admin-products-db';
import { getShopSettings } from '@/lib/admin-settings-db';
import { smsAllowed } from '@/lib/admin-settings';
import { runningDiscounts } from '@/lib/discounts-db';
import { getProductStockSummary } from '@/lib/inventory';
import { whyNotEditable } from '@/lib/order-edit';
import { can } from '@/lib/staff-permissions';
import { bestFirst } from '@/lib/stock-watch';
import { SaleForm } from './SaleForm';

export async function generateMetadata({ searchParams }: PageProps<'/admin/orders/new'>): Promise<Metadata> {
  return { title: (await searchParams).edit ? 'Edit order' : 'New sale' };
}

export default async function NewSalePage({ searchParams }: PageProps<'/admin/orders/new'>) {
  const { edit } = await searchParams;
  const editing = typeof edit === 'string' && /^\d{1,9}$/.test(edit) ? Number(edit) : null;
  const staff = await staffPage(editing ? `/admin/orders/new?edit=${editing}` : '/admin/orders/new', ['orders_sell', 'orders_money']);
  const [products, found, settings, sold, offers] = await Promise.all([listAdminProducts(), editing ? getAdminOrder(editing) : null, getShopSettings(), soldLately(), editing ? [] : runningDiscounts()]);
  if (editing) {
    const mine = found && (can(staff, 'orders_money') || found.by.id === staff.id);
    if (!found || !mine || whyNotEditable(found.order)) notFound();
  }
  return (
    <SaleForm
      key={editing ?? 'new'}
      offers={offers.map(({ id, name, code, rule, once, newOnly }) => ({ id, name, code, rule, needsPhone: once || newOnly }))}
      order={found?.order}
      // One that waits for an OK is not for sale yet, here or in the shop.
      products={bestFirst(products.filter((item) => item.approval === 'ok').map((item) => item.product), sold, (product) => getProductStockSummary(product).isSoldOut)}
      texts={smsAllowed(settings, 'confirmed')}
    />
  );
}
