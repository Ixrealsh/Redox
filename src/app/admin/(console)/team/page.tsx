import type { Metadata } from 'next';
import { staffPage } from '@/lib/admin-page';
import { listOpenInvites, listTeam } from '@/lib/staff-db';
import { cx, PageTitle, ui } from '../../_ui/kit';
import { TeamManager } from './TeamManager';

export const metadata: Metadata = { title: 'Team' };

export default async function TeamPage() {
  await staffPage('/admin/team', 'owner');
  const [team, invites] = await Promise.all([listTeam(), listOpenInvites()]);
  return (
    <div className={cx(ui.page, ui.narrow)}>
      <PageTitle hint="The people who run the shop with you.">Team</PageTitle>
      <TeamManager invites={invites} team={team} />
    </div>
  );
}
