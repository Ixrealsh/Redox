import type { Metadata } from 'next';
import Link from 'next/link';
import { ChevronRightIcon, PlusIcon } from '@/components/ui/Icons';
import { cedis } from '@/lib/activity';
import { listRemoved } from '@/lib/activity-db';
import { staffPage } from '@/lib/admin-page';
import { soldLately } from '@/lib/admin-orders-db';
import { listAdminProducts, type AdminProduct } from '@/lib/admin-products-db';
import { getProductStockSummary } from '@/lib/inventory';
import type { Tone } from '@/lib/order-steps';
import { fieldsOf } from '@/lib/product-form';
import { can } from '@/lib/staff-permissions';
import { runningLow } from '@/lib/stock-watch';
import { cx, PageTitle, SearchForm, Status, Tabs, Thumb, ui, when, withParams } from '../../_ui/kit';
import { PRODUCT_PEOPLE } from '../../_ui/places';
import { RemovedList } from './RemovedList';
import { StockButton } from './StockButton';

export const metadata: Metadata = { title: 'Products' };

const soldOut = ({ product }: AdminProduct) => getProductStockSummary(product).isSoldOut;
const live = (item: AdminProduct) => item.approval === 'ok' && item.product.visibility !== 'hidden';

function stateOf(item: AdminProduct): { label: string; tone: Tone } {
  if (item.approval === 'waiting') return { label: 'To approve', tone: 'todo' };
  if (item.approval === 'declined') return { label: 'Sent back', tone: 'bad' };
  if (item.product.visibility === 'hidden') return { label: 'Hidden', tone: 'off' };
  return soldOut(item) ? { label: 'Sold out', tone: 'bad' } : { label: 'In the shop', tone: 'good' };
}

function stockText(item: AdminProduct): string {
  const stock = getProductStockSummary(item.product);
  if (stock.isSoldOut) return 'Nothing left';
  return stock.hasUnlimitedStock ? 'In stock' : `${stock.totalKnownStock} left`;
}

const plain = (value: string) => value.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

export default async function ProductsPage({ searchParams }: PageProps<'/admin/products'>) {
  const [staff, params] = await Promise.all([staffPage('/admin/products', PRODUCT_PEOPLE), searchParams]);
  const q = typeof params.q === 'string' ? params.q.trim() : '';
  const [all, sold] = await Promise.all([listAdminProducts(), soldLately()]);
  const lowOf = new Map(all.map((item) => [item, live(item) && !soldOut(item) ? runningLow(item.product, sold) : []]));
  const isLow = (item: AdminProduct) => lowOf.get(item)!.length > 0;
  const mayStock = can(staff, 'products_edit');
  const removed = can(staff, 'products_remove') ? await listRemoved('product') : [];
  const filters: Record<string, (item: AdminProduct) => boolean> = {
    '': () => true, waiting: (item) => item.approval !== 'ok', live: (item) => live(item) && !soldOut(item), low: isLow,
    soldout: (item) => live(item) && soldOut(item), hidden: (item) => item.approval === 'ok' && item.product.visibility === 'hidden'
  };
  const tab = typeof params.tab === 'string' && (params.tab in filters || (params.tab === 'removed' && removed.length)) ? params.tab : '';
  const words = plain(q).split(/\s+/).filter(Boolean);
  const matching = all.filter(({ product, createdBy }) => { const text = plain(`${product.name} ${product.category} ${product.colors.join(' ')} ${createdBy ?? ''}`); return words.every((word) => text.includes(word)); });
  const rows = matching.filter(filters[tab] ?? (() => false));
  const tabs = [['', 'All'], ['waiting', 'To approve'], ['live', 'In the shop'], ['low', 'Running low'], ['soldout', 'Sold out'], ['hidden', 'Hidden']]
    .map(([key, label]) => ({ key: key!, label: label!, count: matching.filter(filters[key!]!).length }))
    // Empty shelves nobody asked about stay out of the way.
    .filter((entry) => entry.count > 0 || ['', 'live'].includes(entry.key) || entry.key === tab);
  if (removed.length) tabs.push({ key: 'removed', label: 'Removed', count: removed.length });
  const now = new Date();

  return (
    <div className={ui.page}>
      <PageTitle action={can(staff, 'products_add') && <Link className={cx(ui.btn, ui.main, ui.small)} href="/admin/products/new"><PlusIcon size={15} />Add product</Link>}>Products</PageTitle>
      <SearchForm action="/admin/products" keep={{ tab }} placeholder="Name, kind, colour or who added it" value={q} />
      <Tabs href={(key) => withParams('/admin/products', { q, tab: key })} label="Which products" on={tab} tabs={tabs} tour="product-tabs" />
      {tab === 'removed' ? <RemovedList items={removed.map((item) => ({ id: item.id, name: item.name, who: item.who, at: item.at, photo: String(item.kept.image ?? '') || null }))} /> : rows.length ? (
        <ul className={cx(ui.panel, ui.rows, ui.mt)}>
          {rows.map((item) => {
            const { product } = item;
            const state = stateOf(item);
            const low = lowOf.get(item)!;
            return (
              <li className={cx(mayStock && ui.beside)} key={product.id}>
                <Link className={ui.row} href={`/admin/products/${encodeURIComponent(product.id)}`}>
                  <Thumb src={product.image || null} />
                  <span className={ui.rowMain}>
                    <span className={cx(ui.rowTitle, ui.twoLines)}>{product.name.trim()}</span>
                    <span className={ui.rowText}>{product.colors.length} colour{product.colors.length === 1 ? '' : 's'} · {stockText(item)}</span>
                    {low[0] && <span className={cx(ui.rowText, ui.problem)}>{low[0].left} left: {low[0].color} {low[0].size}{low.length > 1 && ` +${low.length - 1}`}</span>}
                    <span className={cx(ui.rowMeta, ui.narrowOnly)}><b>{cedis(product.price)}</b>{state.tone !== 'good' && <Status {...state} />}</span>
                    <span className={ui.rowText} style={{ fontSize: 13.5, color: 'var(--ink-3)' }}>{item.createdBy ? `Added by ${item.createdBy}` : 'Added'} · {when(item.createdAt, now)}</span>
                  </span>
                  <b className={cx(ui.wideOnly, ui.rowSide)} style={{ width: 100, fontWeight: 600 }}>{cedis(product.price)}</b>
                  <span className={ui.wideOnly} style={{ width: 118 }}><Status {...state} /></span>
                  {!mayStock && <ChevronRightIcon color="var(--ink-3)" size={15} />}
                </Link>
                {mayStock && <div className={ui.actions}><StockButton hex={product.colorHex ?? {}} id={product.id} name={product.name.trim()} sizes={fieldsOf(product).colours.flatMap((colour) => colour.sizes.map(({ size, stock }) => ({ color: colour.name, size, stock })))} /></div>}
              </li>
            );
          })}
        </ul>
      ) : <p className={cx(ui.panel, ui.empty, ui.mt)}>{q ? `Nothing found for “${q}”.` : 'Nothing here.'}</p>}
    </div>
  );
}
