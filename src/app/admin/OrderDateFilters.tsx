'use client';

import { useMemo, useSyncExternalStore } from 'react';
import { ORDER_STATUSES, type Order, type OrderStatus } from '@/types/product';
import { CalendarIcon } from '@/components/ui/Icons';
import { formatCurrency } from '@/lib/format';
import {
  countOrdersByDate,
  countOrdersByStatus,
  ghanaDayKey,
  orderDateWindow,
  placedWithin,
  sortOrders,
  type OrderDateFilter,
  type OrderSort
} from '@/lib/admin-metrics';
import styles from './OrderDateFilters.module.css';

type QuickDate = Exclude<OrderDateFilter, 'day'>;
type StatusFilter = 'all' | OrderStatus;

const QUICK_DATES: { id: QuickDate; label: string; phrase: string }[] = [
  { id: 'today', label: 'Today', phrase: 'today' },
  { id: 'yesterday', label: 'Yesterday', phrase: 'yesterday' },
  { id: 'last7', label: 'Last 7 days', phrase: 'in the last 7 days' },
  { id: 'month', label: 'This month', phrase: 'this month' },
  { id: 'all', label: 'All dates', phrase: '' }
];

/** Pending first: it is the work waiting on the shop. */
const STATUS_ORDER: OrderStatus[] = ['Pending', 'Awaiting Payment', 'Processing', 'Shipped', 'Delivered', 'Cancelled', 'Payment Failed'];

const SORTS: { id: OrderSort; label: string }[] = [
  { id: 'newest', label: 'Newest first' },
  { id: 'oldest', label: 'Oldest first' },
  { id: 'pending', label: 'Pending first' },
  { id: 'highest', label: 'Highest amount' }
];

interface View {
  date: OrderDateFilter;
  day: string;
  status: StatusFilter;
  sort: OrderSort;
}

/*
 * The chosen dates, status and sort are remembered on this device, so an admin
 * who works from "Today · Pending" finds it there next time. A picked day is
 * not kept: it would be stale tomorrow.
 */
const VIEW_KEY = 'redox-admin:order-view';
const DEFAULT_VIEW: View = { date: 'all', day: '', status: 'all', sort: 'newest' };
let view: View | null = null;
const viewListeners = new Set<() => void>();

function loadView(): View {
  if (view) return view;
  view = DEFAULT_VIEW;
  try {
    const saved = JSON.parse(window.localStorage.getItem(VIEW_KEY) || 'null');
    view = {
      date: QUICK_DATES.some((option) => option.id === saved?.date) ? saved.date : DEFAULT_VIEW.date,
      day: '',
      status: (ORDER_STATUSES as readonly string[]).includes(saved?.status) ? saved.status : DEFAULT_VIEW.status,
      sort: SORTS.some((option) => option.id === saved?.sort) ? saved.sort : DEFAULT_VIEW.sort
    };
  } catch {
    // Nothing saved, or storage is blocked: the defaults stand.
  }
  return view;
}

function changeView(patch: Partial<View>) {
  view = { ...loadView(), ...patch };
  try {
    window.localStorage.setItem(VIEW_KEY, JSON.stringify({
      date: view.date === 'day' ? 'all' : view.date,
      status: view.status,
      sort: view.sort
    }));
  } catch {
    // Not remembered, but the list still changes.
  }
  viewListeners.forEach((listener) => listener());
}

function subscribeView(listener: () => void) {
  viewListeners.add(listener);
  return () => {
    viewListeners.delete(listener);
  };
}

/**
 * Which orders the list shows: by the day they were placed (Ghana time), by
 * status (Pending…), then by payment, in the chosen order. Each row of buttons
 * counts with the other filters applied, so a count always matches what a tap
 * would show.
 */
export function useOrderView(orders: Order[], matchesPayment: (order: Order) => boolean, now: Date) {
  const current = useSyncExternalStore(subscribeView, loadView, () => DEFAULT_VIEW);
  const span = useMemo(() => orderDateWindow(current.date, now, current.day), [current.date, current.day, now]);
  const status = current.status;

  const dated = useMemo(() => orders.filter((order) => placedWithin(order, span)), [orders, span]);
  const paymentPool = useMemo(() => (status === 'all' ? dated : dated.filter((order) => order.status === status)), [dated, status]);
  const visible = useMemo(() => sortOrders(paymentPool.filter(matchesPayment), current.sort), [paymentPool, matchesPayment, current.sort]);
  const dateCounts = useMemo(
    () => countOrdersByDate(orders.filter((order) => matchesPayment(order) && (status === 'all' || order.status === status)), now),
    [orders, matchesPayment, status, now]
  );
  const statusCounts = useMemo(() => countOrdersByStatus(dated.filter(matchesPayment)), [dated, matchesPayment]);

  return {
    ...current,
    /** Orders in the chosen dates and status, any payment: the payment buttons count these. */
    paymentPool,
    /** What the table shows. */
    visible,
    dateCounts,
    statusCounts,
    statusTotal: dated.filter(matchesPayment).length,
    today: ghanaDayKey(now),
    includes: (order: Order) => placedWithin(order, span) && (status === 'all' || order.status === status),
    setDate: (date: OrderDateFilter, day = '') => changeView({ date, day }),
    setStatus: (next: StatusFilter) => changeView({ status: next }),
    setSort: (sort: OrderSort) => changeView({ sort }),
    showEverything: () => changeView({ date: 'all', day: '', status: 'all' })
  };
}

export type OrderView = ReturnType<typeof useOrderView>;

const dayFormatter = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });

function formatDay(day: string) {
  const date = new Date(`${day}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? day : dayFormatter.format(date);
}

export function OrderDateFilters({ view: orderView, paymentWord }: { view: OrderView; paymentWord: string }) {
  const pickedDay = orderView.date === 'day' && orderView.day ? formatDay(orderView.day) : '';
  const phrase = pickedDay ? `on ${pickedDay}` : QUICK_DATES.find((option) => option.id === orderView.date)?.phrase || '';
  const count = orderView.visible.length;
  const total = orderView.visible.reduce((sum, order) => sum + (Number(order.price) || 0), 0);
  const statusWord = orderView.status === 'all' ? '' : orderView.status.toLowerCase();
  // Pending always shows (it is the one to watch); other statuses only when there are some, or when chosen.
  const statuses = STATUS_ORDER.filter((id) => id === 'Pending' || id === orderView.status || (orderView.statusCounts[id] || 0) > 0);

  return (
    <div className={styles.panel}>
      <div className={styles.row}>
        <div aria-label="Show orders placed" className={styles.chips} role="group">
          {QUICK_DATES.map(({ id, label }) => (
            <button aria-pressed={orderView.date === id} className={styles.chip} key={id} onClick={() => orderView.setDate(id)} type="button">
              {label}
              <span className={styles.count}>{orderView.dateCounts[id]}</span>
            </button>
          ))}
          <label className={`${styles.chip} ${styles.dayChip}`} data-active={Boolean(pickedDay)} title="Show the orders of one day">
            <CalendarIcon size={16} weight="bold" />
            {pickedDay || 'Pick a day'}
            <input
              aria-label="Pick a day"
              className={styles.dayInput}
              max={orderView.today}
              onChange={(event) => orderView.setDate(event.target.value ? 'day' : 'all', event.target.value)}
              onClick={(event) => {
                // Opens the calendar wherever the chip is tapped, not only on its icon.
                try {
                  event.currentTarget.showPicker();
                } catch {
                  // Older browsers open it themselves.
                }
              }}
              type="date"
              value={pickedDay ? orderView.day : ''}
            />
          </label>
        </div>

        <label className={styles.sort}>
          <span>Sort</span>
          <select onChange={(event) => orderView.setSort(event.target.value as OrderSort)} value={orderView.sort}>
            {SORTS.map(({ id, label }) => (
              <option key={id} value={id}>{label}</option>
            ))}
          </select>
        </label>
      </div>

      <div aria-label="Show orders with status" className={`${styles.chips} ${styles.statusRow}`} role="group">
        <button aria-pressed={orderView.status === 'all'} className={styles.chip} onClick={() => orderView.setStatus('all')} type="button">
          All statuses
          <span className={styles.count}>{orderView.statusTotal}</span>
        </button>
        {statuses.map((id) => {
          const n = orderView.statusCounts[id] || 0;
          return (
            <button
              aria-pressed={orderView.status === id}
              className={styles.chip}
              data-waiting={id === 'Pending' && n > 0}
              key={id}
              onClick={() => orderView.setStatus(id)}
              type="button"
            >
              {id}
              <span className={styles.count}>{n}</span>
            </button>
          );
        })}
      </div>

      <p aria-live="polite" className={styles.summary}>
        <strong>{count}</strong> {[paymentWord, statusWord].filter(Boolean).join(' ')}{paymentWord || statusWord ? ' ' : ''}
        {count === 1 ? 'order' : 'orders'}{phrase ? ` ${phrase}` : ''}
        {count > 0 && <> · <strong>{formatCurrency(total)}</strong></>}
      </p>
    </div>
  );
}
