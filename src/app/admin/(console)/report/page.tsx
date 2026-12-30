import type { Metadata } from 'next';
import { cedis } from '@/lib/activity';
import { getReport, REPORT_PERIODS, type ReportPeriod } from '@/lib/admin-orders-db';
import { staffPage } from '@/lib/admin-page';
import { cx, onDay, PageTitle, Tabs, ui, withParams } from '../../_ui/kit';
import { DayChart } from './DayChart';
import styles from './Report.module.css';

export const metadata: Metadata = { title: 'Report' };

export default async function ReportPage({ searchParams }: PageProps<'/admin/report'>) {
  const [, params] = await Promise.all([staffPage('/admin/report', 'figures'), searchParams]);
  const period = (REPORT_PERIODS.find((entry) => entry.key === params.period)?.key ?? 'month') as ReportPeriod;
  const report = await getReport(period);
  const most = Math.max(1, ...report.best.map((item) => item.items));
  const figures: [string, string][] = [
    ['Money in', cedis(Math.round(report.sold))], ['Paid orders', report.orders.toLocaleString('en-GH')], ['Items sold', report.items.toLocaleString('en-GH')],
    ['Average order', report.orders ? cedis(Math.round(report.sold / report.orders)) : '–']
  ];

  return (
    <div className={ui.page}>
      <PageTitle hint="Only orders that were really paid.">Report</PageTitle>
      <Tabs href={(key) => withParams('/admin/report', { period: key })} label="Which days" on={period} tabs={REPORT_PERIODS} tour="days" />
      <div className={ui.figures}>{figures.map(([label, value]) => <div className={ui.figure} key={label}><span>{label}</span><b>{value}</b></div>)}</div>

      {period !== 'today' && report.days.length > 0 && (
        <section aria-labelledby="days" className={cx(ui.block, ui.mt)}><DayChart count={period === 'week' ? 7 : 30} days={report.days} today={new Date().toISOString().slice(0, 10)} /></section>
      )}

      <div className={ui.halves}>
        <section aria-labelledby="from">
          <div className={ui.sectionTitle}><h2 id="from">Where orders come from</h2></div>
          <div className={cx(ui.panel, ui.rows)}>
            {report.from.map((row) => <div className={ui.row} key={row.key} style={{ minHeight: 54 }}><span className={ui.rowMain}><span className={ui.rowTitle}>{row.label}</span></span><span className={styles.pair}><b>{cedis(Math.round(row.money))}</b><small>{row.orders} order{row.orders === 1 ? '' : 's'}</small></span></div>)}
          </div>
        </section>
        <section aria-labelledby="best">
          <div className={ui.sectionTitle}><h2 id="best">Selling best</h2></div>
          <div className={cx(ui.panel, ui.rows)}>
            {report.best.map((item) => (
              <div className={ui.row} key={item.slug} style={{ minHeight: 54 }}>
                <span className={ui.rowMain}><span className={ui.rowTitle}>{item.name}</span><span aria-hidden="true" className={styles.track}><i style={{ width: `${(item.items / most) * 100}%` }} /></span></span>
                <span className={styles.pair}><b>{item.items}</b><small>{cedis(Math.round(item.money))}</small></span>
              </div>
            ))}
            {!report.best.length && <p className={ui.emptySmall}>Nothing sold in these days.</p>}
          </div>
        </section>
      </div>

      <section aria-labelledby="workers" className={ui.mt2} data-tour="workers">
        <div className={ui.sectionTitle}><h2 id="workers">What each person did</h2></div>
        <ul className={cx(ui.panel, ui.rows)}>
          {report.workers.map((person) => (
            <li className={styles.worker} key={person.id}>
              <span><b>{person.name}</b>{!person.active && <span className={ui.tag} style={{ marginLeft: 8 }}>Left the team</span>}</span>
              <dl>
                <div><dt>Sales</dt><dd>{person.sales}{person.salesMoney > 0 && <small> {cedis(Math.round(person.salesMoney))}</small>}</dd></div>
                <div><dt>Packed</dt><dd>{person.packed}</dd></div>
                <div><dt>Sent</dt><dd>{person.sent}</dd></div>
                <div><dt>Payments</dt><dd>{person.payments}</dd></div>
                <div><dt>Products</dt><dd>{person.products}</dd></div>
              </dl>
            </li>
          ))}
        </ul>
        <p className={ui.help} style={{ marginTop: 10 }}>{report.recordingSince ? `The shop started writing down who did what on ${onDay(report.recordingSince)}. Work from before that has no name on it.` : 'Names start showing from now on.'}</p>
      </section>
    </div>
  );
}
