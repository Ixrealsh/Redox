import type { Metadata } from 'next';
import Link from 'next/link';
import { PlusIcon } from '@/components/ui/Icons';
import { cedis } from '@/lib/activity';
import { listOrders, ORDER_TABS } from '@/lib/admin-orders-db';
import { staffPage } from '@/lib/admin-page';
import { smsAllowed } from '@/lib/admin-settings';
import { getShopSettings } from '@/lib/admin-settings-db';
import { listTeamNames } from '@/lib/staff-db';
import { can } from '@/lib/staff-permissions';
import { packs, printsSlips } from '../../_ui/jobs';
import { cx, PageTitle, Pager, SearchForm, Tabs, ui, withParams } from '../../_ui/kit';
import { PrintAll } from '../../_ui/OrderActions';
import { CleanUpButton } from './CleanUpButton';
import { OrderFilters } from './OrderFilters';
import { OrderList } from './OrderList';

export const metadata: Metadata = { title: 'Orders' };

const KEEP = ['date', 'day', 'from', 'paid', 'who', 'sort'] as const;

export default async function OrdersPage({ searchParams }: PageProps<'/admin/orders'>) {
  const [staff, raw] = await Promise.all([staffPage('/admin/orders', 'orders_view'), searchParams]);
  const params = Object.fromEntries(Object.entries(raw).map(([key, value]) => [key, Array.isArray(value) ? value[0] : value])) as Record<string, string | undefined>;
  const [list, people, settings] = await Promise.all([listOrders({ ...params, page: Number(params.page) || 1 }), listTeamNames(), getShopSettings()]);
  const may = { pack: packs(staff), print: printsSlips(staff), remove: can(staff, 'orders_remove'), edit: can(staff, 'orders_money') || can(staff, 'orders_sell') ? { all: can(staff, 'orders_money'), by: staff.id } : null };
  const texts = smsAllowed(settings, 'sent');
  // A text that is switched off in Settings is not missing.
  const rows = list.rows.map((row) => (row.textMissing && !smsAllowed(settings, row.textMissing) ? { ...row, textMissing: null } : row));
  // Whoever paid first comes out of the printer first, whichever way the list runs.
  const waiting = may.pack && list.tab === 'pack' ? [...list.rows].sort((a, b) => a.at.localeCompare(b.at)).flatMap(({ quick }) => quick ?? []) : [];
  const kept = Object.fromEntries(KEEP.map((key) => [key, params[key]]));
  const link = (next: Record<string, string | number | undefined>) => withParams('/admin/orders', { q: params.q, tab: list.tab, ...kept, ...next });
  const narrowed = KEEP.some((key) => key !== 'sort' && params[key]);

  return (
    <div className={ui.page}>
      <PageTitle action={can(staff, 'orders_sell') && <Link className={cx(ui.btn, ui.hot, ui.small)} href="/admin/orders/new"><PlusIcon size={15} />New sale</Link>}>Orders</PageTitle>
      <SearchForm action="/admin/orders" keep={{ tab: list.tab, ...kept }} placeholder="Order number, name, phone or product" value={params.q ?? ''} />
      <Tabs href={(tab) => link({ tab, page: undefined })} label="Which orders" on={list.tab} tabs={ORDER_TABS.map((tab) => ({ ...tab, count: list.counts[tab.key] }))} tour="order-tabs" />
      <OrderFilters people={people} />
      {list.rows.length > 0 && (narrowed || params.q) && (
        <p className={ui.hint} style={{ marginTop: 12 }}>{list.total.toLocaleString('en-GH')} order{list.total === 1 ? '' : 's'}{can(staff, 'figures') && list.money > 0 && <> · {cedis(list.money)} paid</>} · <Link className={ui.link} href="/admin/orders">Show all orders</Link></p>
      )}
      {list.tab === 'unpaid' && list.counts.unpaid > 0 && !params.q && (
        <div className={cx(ui.note, ui.mt)} style={{ alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={{ flex: '1 1 220px' }}>These people left before paying, or their payment failed. If money comes in later, the order moves to “To pack” by itself.</span>
          <CleanUpButton canCheck={can(staff, 'orders_pack') || can(staff, 'orders_money')} canClear={can(staff, 'orders_remove')} />
        </div>
      )}
      {waiting.length > 1 && (
        <div className={cx(ui.note, ui.mt)} style={{ alignItems: 'center', justifyContent: 'space-between' }}>
          <span><b>{list.counts.pack} orders</b> wait to be packed</span>
          <PrintAll orders={waiting} />
        </div>
      )}
      {list.rows.length ? (
        // A search that finds the one order opens it at once.
        <OrderList key={`${params.q ?? ''}|${list.tab}|${list.page}`} may={may} me={staff.name} now={new Date().toISOString()} open={params.q && list.rows.length === 1 ? list.rows[0]!.id : null} rows={rows} texts={texts} />
      ) : (
        <p className={cx(ui.panel, ui.empty, ui.mt)}>{params.q ? `Nothing found for “${params.q}”.` : narrowed ? 'No orders match these filters.' : list.tab === 'pack' ? 'Everything is packed.' : 'No orders here.'}{(narrowed || params.q) && <><br /><Link className={ui.link} href="/admin/orders">Show all orders</Link></>}</p>
      )}
      <Pager href={(page) => link({ page })} page={list.page} pages={list.pages} />
    </div>
  );
}
