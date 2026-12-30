import type { Metadata } from 'next';
import Link from 'next/link';
import { PlusIcon } from '@/components/ui/Icons';
import { cedis } from '@/lib/activity';
import { staffPage } from '@/lib/admin-page';
import { discountIdeas } from '@/lib/discount-ideas';
import { discountFigures, listDiscounts, shopHabits } from '@/lib/discounts-db';
import { can } from '@/lib/staff-permissions';
import { cx, PageTitle, ui } from '../../_ui/kit';
import { DiscountList } from './DiscountList';
import { Ideas } from './Ideas';
import styles from './Discounts.module.css';

export const metadata: Metadata = { title: 'Discounts' };

export default async function DiscountsPage({ searchParams }: PageProps<'/admin/discounts'>) {
  const staff = await staffPage('/admin/discounts', 'discounts');
  const { share } = await searchParams;
  const money = can(staff, 'figures');
  const [discounts, figures] = await Promise.all([listDiscounts(), money ? discountFigures() : null]);
  if (!discounts.length) {
    return (
      <div className={ui.page}>
        <PageTitle hint="Pick one to start. You can change everything, and nothing is live until you save it.">Discounts</PageTitle>
        <Ideas ideas={discountIdeas(await shopHabits(), [])} />
      </div>
    );
  }
  const running = discounts.filter(({ state }) => state === 'running').length;
  // Two handfuls of orders is the least that says anything.
  const learned = figures && figures.orders >= 10 && figures.without > 0 ? Math.round(((figures.withOne - figures.without) / figures.without) * 100) : null;
  return (
    <div className={ui.page}>
      <PageTitle action={<Link className={cx(ui.btn, ui.main)} data-tour="discount-new" href="/admin/discounts/new"><PlusIcon size={18} />New discount</Link>} hint="One order gets one discount, the best one. They never add up.">Discounts</PageTitle>
      {figures && (
        <div className={ui.figures}>
          <div className={ui.figure}><span>Running now</span><b>{running}</b></div>
          <div className={ui.figure}><span>Orders, 30 days</span><b>{figures.orders.toLocaleString('en-GH')}</b></div>
          <div className={ui.figure}><span>Given away</span><b>{cedis(figures.given)}</b></div>
          <div className={ui.figure}><span>Those orders paid</span><b>{cedis(figures.sold)}</b></div>
        </div>
      )}
      {learned !== null && figures && <p className={cx(ui.note, learned >= 0 ? ui.noteGood : ui.noteWarn, styles.learned)}>{learned >= 0 ? `It works: an order with a discount pays ${cedis(figures.withOne)}, one without pays ${cedis(figures.without)}.` : `An order with a discount pays ${cedis(figures.withOne)}, one without pays ${cedis(figures.without)}. Ask people to buy a little more to get it.`}</p>}
      <DiscountList discounts={discounts} figures={money} now={new Date().toISOString()} share={typeof share === 'string' && /^\d{1,9}$/.test(share) ? Number(share) : null} texts={can(staff, 'texts')} />
    </div>
  );
}
