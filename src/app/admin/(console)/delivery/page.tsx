import type { Metadata } from 'next';
import { staffPage } from '@/lib/admin-page';
import { DeliverySettingsPanel } from '../../DeliverySettingsPanel';
import { cx, PageTitle, ui } from '../../_ui/kit';

export const metadata: Metadata = { title: 'Delivery' };

export default async function DeliveryPage() {
  await staffPage('/admin/delivery', 'delivery');
  return (
    <div className={ui.page}>
      <PageTitle hint="Where you deliver, what it costs, and store pickup.">Delivery</PageTitle>
      <div className={cx(ui.mt)}><DeliverySettingsPanel /></div>
    </div>
  );
}
