import type { Metadata } from 'next';
import { staffPage } from '@/lib/admin-page';
import { BotPanel } from '../../BotPanel';
import { cx, PageTitle, ui } from '../../_ui/kit';

export const metadata: Metadata = { title: 'WhatsApp' };

export default async function ChatsPage({ searchParams }: PageProps<'/admin/chats'>) {
  const [staff, params] = await Promise.all([staffPage('/admin/chats', 'chats'), searchParams]);
  const tab = params.tab === 'learning' ? 'learning' : 'inbox';
  return (
    <div className={ui.page}>
      <PageTitle hint="Orders and chats the bot needs you for, and what it has learned.">WhatsApp</PageTitle>
      <div className={cx(ui.mt)}><BotPanel key={tab} owner={staff.isOwner} start={tab} /></div>
    </div>
  );
}
