import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getOrderDesk } from '@/lib/admin-order-desk';
import { staffPage } from '@/lib/admin-page';
import { PageTop, ui } from '../../../_ui/kit';
import { OrderDesk } from './OrderDesk';

export const metadata: Metadata = { title: 'Order' };

export default async function OrderPage({ params }: PageProps<'/admin/orders/[id]'>) {
  const { id } = await params;
  const staff = await staffPage(`/admin/orders/${id}`, 'orders_view');
  const desk = await getOrderDesk(staff, id);
  if (!desk) notFound();
  return (
    <div className={ui.page}>
      <PageTop back={{ href: '/admin/orders', label: 'Orders' }} title={desk.found.order.orderNumber ?? 'Not paid yet'} />
      <OrderDesk desk={desk} />
    </div>
  );
}
