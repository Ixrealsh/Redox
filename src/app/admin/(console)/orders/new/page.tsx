import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getAdminOrder, soldLately } from '@/lib/admin-orders-db';
import { staffPage } from '@/lib/admin-page';
import { listAdminProducts } from '@/lib/admin-products-db';
import { getShopSettings } from '@/lib/admin-settings-db';
import { smsAllowed } from '@/lib/admin-settings';
import { isPhonePayment } from '@/lib/in-person-payment';
import { getProductStockSummary } from '@/lib/inventory';
import { can } from '@/lib/staff-permissions';
import { bestFirst } from '@/lib/stock-watch';
import { SaleForm } from './SaleForm';

export const metadata: Metadata = { title: 'New sale' };

export default async function NewSalePage({ searchParams }: PageProps<'/admin/orders/new'>) {
  const { edit } = await searchParams;
  const editing = typeof edit === 'string' && /^\d{1,9}$/.test(edit) ? Number(edit) : null;
  const staff = await staffPage(editing ? `/admin/orders/new?edit=${editing}` : '/admin/orders/new', ['orders_sell', 'orders_money']);
  const [products, found, settings, sold] = await Promise.all([listAdminProducts(), editing ? getAdminOrder(editing) : null, getShopSettings(), soldLately()]);
  if (editing) {
    const mine = found && (can(staff, 'orders_money') || found.by.id === staff.id);
    if (!found || !mine || found.order.source !== 'admin' || isPhonePayment(found.order.paymentReference)) notFound();
  }
  return (
    <SaleForm
      key={editing ?? 'new'}
      order={found?.order}
      // One that waits for an OK is not for sale yet, here or in the shop.
      products={bestFirst(products.filter((item) => item.approval === 'ok').map((item) => item.product), sold, (product) => getProductStockSummary(product).isSoldOut)}
      texts={smsAllowed(settings, 'confirmed')}
    />
  );
}
