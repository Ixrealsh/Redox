import type { Metadata } from 'next';
import { getShopSettings, smsUsedToday } from '@/lib/admin-settings-db';
import { staffPage } from '@/lib/admin-page';
import { ensureOrdersSchema } from '@/lib/catalog-db';
import { getSmsStatus } from '@/lib/sms';
import { AUDIENCES } from '@/lib/sms-broadcast';
import { contactsIn, listContacts, listSmsCampaigns } from '@/lib/sms-broadcast-db';
import { cx, PageTitle, ui } from '../../_ui/kit';
import { TextComposer } from './TextComposer';

export const metadata: Metadata = { title: 'Text customers' };

export default async function TextsPage() {
  await staffPage('/admin/texts', 'texts');
  await ensureOrdersSchema();
  const [contacts, campaigns, settings, used] = await Promise.all([listContacts(), listSmsCampaigns(), getShopSettings(), smsUsedToday()]);
  return (
    <div className={cx(ui.page, ui.narrow)}>
      <PageTitle hint="One text to many people. Each one costs money, so make it count.">Text customers</PageTitle>
      <TextComposer
        campaigns={campaigns}
        groups={AUDIENCES.map((group) => ({ ...group, count: contactsIn(contacts, group.id).length }))}
        left={settings.smsDailyLimit > 0 ? Math.max(0, settings.smsDailyLimit - used) : null}
        problem={!getSmsStatus().configured ? 'Texts are not set up on the server (Hubtel).' : !settings.smsMaster ? 'All texts are switched off in Settings.' : null}
      />
    </div>
  );
}
