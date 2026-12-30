import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { PlusIcon } from '@/components/ui/Icons';
import { cedis } from '@/lib/activity';
import { listActivity } from '@/lib/activity-db';
import { getHome } from '@/lib/admin-home';
import { listOrders } from '@/lib/admin-orders-db';
import { staffPage } from '@/lib/admin-page';
import { smsAllowed } from '@/lib/admin-settings';
import { getShopSettings } from '@/lib/admin-settings-db';
import { OWNER_NAME } from '@/lib/staff-db';
import { can, canAny } from '@/lib/staff-permissions';
import { AdminInstallBanner } from '../AdminInstall';
import { ActivityList } from '../_ui/ActivityList';
import { packs, printsSlips } from '../_ui/jobs';
import { cx, LinkRow, PageTitle, ui } from '../_ui/kit';
import { PrintAll } from '../_ui/OrderActions';
import { OrderList } from './orders/OrderList';

export const metadata: Metadata = { title: 'Home' };

function hello(name: string): string {
  const hour = new Date().getUTCHours();
  const first = name === OWNER_NAME ? '' : `, ${name.split(' ')[0]}`;
  return `${hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening'}${first}`;
}

/** The first few to pack, right here with their Print button. */
const FIRST_FEW = 4;

/** What waits for this person today, and nothing they can't act on. */
export default async function HomePage({ searchParams }: PageProps<'/admin'>) {
  const staff = await staffPage('/admin');
  // The "Change this picture" link on the shop's own homepage.
  if ((await searchParams).edit === 'homepage') redirect('/admin/homepage');
  const everyone = can(staff, 'activity');
  const [home, activity, toPack, settings] = await Promise.all([
    getHome(staff), listActivity({ limit: 6, quiet: true, ...(everyone ? {} : { who: staff.id }) }), packs(staff) ? listOrders({ tab: 'pack' }) : null, getShopSettings()
  ]);
  const { orders, products } = home;
  const waiting = toPack?.rows.flatMap((row) => (row.quick ? [{ ...row, quick: row.quick }] : [])) ?? [];
  // Listed with their buttons just above, so not a second time.
  const todo = home.todo.filter((entry) => entry.key !== 'pack' || !waiting.length);
  const figures = [
    orders && can(staff, 'orders_view') && { label: 'Orders today', value: String(orders.ordersToday), href: '/admin/orders?date=today' },
    orders && can(staff, 'figures') && { label: 'Money today', value: cedis(Math.round(orders.soldToday)), href: '/admin/report' },
    orders && can(staff, 'orders_view') && { label: 'Being packed', value: String(orders.packing), href: '/admin/orders?tab=packing' },
    products && { label: 'In the shop', value: `${products.live} product${products.live === 1 ? '' : 's'}`, href: '/admin/products' }
  ].filter((entry) => entry && typeof entry === 'object');

  return (
    <div className={ui.page}>
      <PageTitle
        action={
          <div className={cx(ui.buttons, ui.wideFlex)}>
            {can(staff, 'products_add') && <Link className={cx(ui.btn, ui.quiet)} href="/admin/products/new">Add product</Link>}
            {can(staff, 'orders_sell') && <Link className={cx(ui.btn, ui.hot)} href="/admin/orders/new"><PlusIcon size={16} />New sale</Link>}
          </div>
        }
      >
        {hello(staff.name)}
      </PageTitle>
      <AdminInstallBanner />
      {figures.length > 0 && <div className={ui.figures}>{figures.map((figure) => figure && <Link className={ui.figure} href={figure.href} key={figure.label}><span>{figure.label}</span><b>{figure.value}</b></Link>)}</div>}
      <div className={ui.halves}>
        <div className={ui.stack} style={{ gap: 26 }}>
          {waiting.length > 0 && (
            <section aria-labelledby="pack" data-tour="pack">
              <div className={ui.sectionTitle} style={{ alignItems: 'center' }}><h2 id="pack">To pack <span style={{ color: 'var(--ink-3)', fontWeight: 500 }}>{toPack!.total}</span></h2><PrintAll orders={waiting.map((row) => row.quick)} /></div>
              <OrderList may={{ pack: true, print: printsSlips(staff), remove: can(staff, 'orders_remove') }} me={staff.name} now={new Date().toISOString()} rows={waiting.slice(0, FIRST_FEW)} short texts={smsAllowed(settings, 'sent')} />
              {toPack!.total > FIRST_FEW && <div className={ui.panel} style={{ marginTop: 10 }}><LinkRow href="/admin/orders?tab=pack" title={`See all ${toPack!.total}`} /></div>}
            </section>
          )}
          <section aria-labelledby="needs" data-tour="needs">
            <div className={ui.sectionTitle}><h2 id="needs">Needs you</h2></div>
            <div className={cx(ui.panel, ui.rows)}>
              {todo.map((entry) => <LinkRow count={entry.key === 'name' ? undefined : entry.count} detail={entry.detail} hot={entry.key === 'pack' || entry.key === 'rider'} href={entry.href} key={entry.key} title={entry.title} />)}
              {!todo.length && <p className={ui.emptySmall}>{waiting.length ? 'Nothing else right now.' : 'Nothing right now. All is done.'}</p>}
            </div>
          </section>
        </div>
        <section aria-labelledby="did">
          <div className={ui.sectionTitle}><h2 id="did">{everyone ? 'What the team did last' : 'What you did last'}</h2>{everyone && <Link href="/admin/activity">See all</Link>}</div>
          <div className={ui.block}><ActivityList empty="Nothing yet. What you do here shows up in this list." rows={activity.rows} undo={canAny(staff, ['products_edit', 'products_remove', 'orders_remove'])} /></div>
        </section>
      </div>
    </div>
  );
}
