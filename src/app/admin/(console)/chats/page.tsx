import type { Metadata } from 'next';
import { staffPage } from '@/lib/admin-page';
import { BotPanel } from '../../BotPanel';
import { cx, PageTitle, ui } from '../../_ui/kit';

export const metadata: Metadata = { title: 'WhatsApp' };

export default async function ChatsPage() {
  const staff = await staffPage('/admin/chats', 'chats');
  return (
    <div className={ui.page}>
      <PageTitle hint="Chats the bot needs a person for, and what it has learned.">WhatsApp</PageTitle>
      <div className={cx(ui.mt)}><BotPanel owner={staff.isOwner} /></div>
    </div>
  );
}
