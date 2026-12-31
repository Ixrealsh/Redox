import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { cedis } from '@/lib/activity';
import { staffPage } from '@/lib/admin-page';
import { can } from '@/lib/staff-permissions';
import { cx, PageTop, ui } from '../../../_ui/kit';
import { DiscountForm } from '../DiscountForm';
import { DiscountMenu } from '../DiscountMenu';
import { shopParts } from '../shop-parts';

export const metadata: Metadata = { title: 'Discount' };

export default async function DiscountPage({ params }: PageProps<'/admin/discounts/[id]'>) {
  const { id } = await params;
  const staff = await staffPage(`/admin/discounts/${encodeURIComponent(id)}`, 'discounts');
  const { products, habits, discounts } = await shopParts();
  const discount = discounts.find((entry) => String(entry.id) === id);
  if (!discount) notFound();
  const money = can(staff, 'figures');
  return (
    <div className={ui.page}>
      <PageTop action={<DiscountMenu discount={discount} texts={can(staff, 'texts')} />} back={{ href: '/admin/discounts', label: 'Discounts' }} title={discount.name} />
      <div className={ui.figures}>
        <div className={ui.figure}><span>Used</span><b>{discount.uses.toLocaleString('en-GH')}{discount.maxUses !== null && ` of ${discount.maxUses.toLocaleString('en-GH')}`}</b></div>
        {money && <div className={ui.figure}><span>Given away</span><b>{cedis(discount.given)}</b></div>}
        {money && <div className={ui.figure}><span>Those orders paid</span><b>{cedis(discount.sold)}</b></div>}
      </div>
      {discount.state === 'ended' && <p className={cx(ui.note, ui.noteWarn, ui.mt)}>{discount.maxUses !== null && discount.uses >= discount.maxUses ? 'It is all used. Allow more orders to start it again.' : 'It is over. Choose a later end to start it again.'}</p>}
      {discount.state === 'off' && <p className={cx(ui.note, ui.noteWarn, ui.mt)}>It is switched off, so nobody gets it. Switch it on in the list.</p>}
      <DiscountForm id={discount.id} uses={discount.uses} others={discounts.filter((entry) => entry.id !== discount.id && !entry.code && (entry.state === 'running' || entry.state === 'soon')).map(({ name }) => name)} products={products} start={discount} usual={habits.spend} />
    </div>
  );
}
