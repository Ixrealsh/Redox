import type { Metadata } from 'next';
import Link from 'next/link';
import { ACTIVITY_FILTERS, TELEGRAM_BOT, UNDO_DAYS, WHATSAPP_BOT } from '@/lib/activity';
import { listActivity } from '@/lib/activity-db';
import { staffPage } from '@/lib/admin-page';
import { listTeamNames } from '@/lib/staff-db';
import { canAny } from '@/lib/staff-permissions';
import { ActivityList } from '../../_ui/ActivityList';
import { cx, PageTitle, Pager, Tabs, ui, withParams } from '../../_ui/kit';

export const metadata: Metadata = { title: 'Activity' };

export default async function ActivityPage({ searchParams }: PageProps<'/admin/activity'>) {
  const [staff, params] = await Promise.all([staffPage('/admin/activity', 'activity'), searchParams]);
  const filter = ACTIVITY_FILTERS.find((entry) => entry.key === params.about);
  const people = [...(await listTeamNames()), WHATSAPP_BOT, TELEGRAM_BOT];
  const who = people.find((person) => person.id === params.who)?.id ?? '';
  const { rows, page, pages } = await listActivity({ kinds: filter?.kinds, who, page: Number(params.page) || 1 });
  const link = (next: Record<string, string | number>) => withParams('/admin/activity', { about: filter?.key, who, ...next });

  return (
    <div className={cx(ui.page, ui.narrow)}>
      <PageTitle hint={`Everything the team did, newest first. Product changes and removed things can be put back for ${UNDO_DAYS} days.`}>Activity</PageTitle>
      <Tabs href={(about) => link({ about, page: '' })} label="About" on={filter?.key ?? ''} tabs={[{ key: '', label: 'All' }, ...ACTIVITY_FILTERS]} />
      <nav aria-label="Who" className={cx(ui.rail, ui.filters)} data-tour="people">
        {[{ id: '', name: 'Everyone' }, ...people].map((person) => <Link aria-current={who === person.id ? 'true' : undefined} className={cx(ui.chip, who === person.id && ui.chipOn)} href={link({ who: person.id, page: '' })} key={person.id} scroll={false}>{person.name}</Link>)}
      </nav>
      <div className={cx(ui.block, ui.mt)} data-tour="history"><ActivityList empty="Nothing here yet." rows={rows} undo={canAny(staff, ['products_edit', 'products_remove', 'orders_remove'])} /></div>
      <Pager href={(next) => link({ page: next })} page={page} pages={pages} />
    </div>
  );
}
