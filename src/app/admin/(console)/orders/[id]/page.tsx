import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { listActivity } from '@/lib/activity-db';
import { getAdminOrder } from '@/lib/admin-orders-db';
import { staffPage } from '@/lib/admin-page';
import { getShopSettings } from '@/lib/admin-settings-db';
import { smsAllowed } from '@/lib/admin-settings';
import { quickOrder } from '@/lib/order-steps';
import { can } from '@/lib/staff-permissions';
import { printsSlips } from '../../../_ui/jobs';
import { cx, PageTop, ui } from '../../../_ui/kit';
import { PrintButton } from '../../../_ui/OrderActions';
import { OrderDesk } from './OrderDesk';

export const metadata: Metadata = { title: 'Order' };

export default async function OrderPage({ params }: PageProps<'/admin/orders/[id]'>) {
  const { id } = await params;
  const staff = await staffPage(`/admin/orders/${id}`, 'orders_view');
  const found = /^\d{1,9}$/.test(id) ? await getAdminOrder(Number(id)) : null;
  if (!found) notFound();
  const quick = quickOrder(found.order);
  // While it waits to be packed, the big button below prints it.
  const slip = quick && printsSlips(staff) && quick.status !== 'Cancelled' && !(can(staff, 'orders_pack') && quick.next?.action === 'print');
  const [history, settings] = await Promise.all([listActivity({ about: { kind: 'order', id }, limit: 40 }), getShopSettings()]);
  return (
    <div className={ui.page}>
      <PageTop
        action={slip && <PrintButton order={quick} />}
        back={{ href: '/admin/orders', label: 'Orders' }}
        title={found.order.orderNumber ?? 'Not paid yet'}
      />
      <OrderDesk
        found={found}
        history={history.rows}
        may={{
          pack: can(staff, 'orders_pack'), money: can(staff, 'orders_money'), remove: can(staff, 'orders_remove'), sell: can(staff, 'orders_sell'),
          // Whoever recorded a sale may fix it; anyone else's needs the payments switch.
          edit: found.order.source === 'admin' && (can(staff, 'orders_money') || (can(staff, 'orders_sell') && found.by.id === staff.id))
        }}
        texts={{ confirmed: smsAllowed(settings, 'confirmed'), sent: smsAllowed(settings, 'sent') }}
      />
      <span className={cx(ui.narrowOnly)} style={{ display: 'block', height: 1 }} />
    </div>
  );
}
