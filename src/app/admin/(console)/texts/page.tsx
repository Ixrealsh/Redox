import type { Metadata } from 'next';
import { getShopSettings, smsUsedToday } from '@/lib/admin-settings-db';
import { staffPage } from '@/lib/admin-page';
import { ensureOrdersSchema } from '@/lib/catalog-db';
import { listSavedBatches, listSavedNumbers } from '@/lib/saved-contacts-db';
import { getSmsStatus } from '@/lib/sms';
import { AUDIENCES } from '@/lib/sms-broadcast';
import { listContacts, listSmsCampaigns, peopleIn } from '@/lib/sms-broadcast-db';
import { cx, PageTitle, ui } from '../../_ui/kit';
import { TextComposer } from './TextComposer';

export const metadata: Metadata = { title: 'Text customers' };

export default async function TextsPage({ searchParams }: PageProps<'/admin/texts'>) {
  await staffPage('/admin/texts', 'texts');
  const { import: wantsImport, say } = await searchParams;
  await ensureOrdersSchema();
  const [contacts, saved, batches, campaigns, settings, used] = await Promise.all([listContacts(), listSavedNumbers(), listSavedBatches(), listSmsCampaigns(), getShopSettings(), smsUsedToday()]);
  return (
    <div className={cx(ui.page, ui.narrow)}>
      <PageTitle hint="One text to many people. Each one costs money, so make it count.">Text customers</PageTitle>
      <TextComposer
        batches={batches}
        campaigns={campaigns}
        groups={AUDIENCES.map((group) => ({ ...group, count: peopleIn(contacts, saved, group.id).length }))}
        importing={wantsImport === '1'}
        say={typeof say === 'string' ? say.slice(0, 600) : ''}
        left={settings.smsDailyLimit > 0 ? Math.max(0, settings.smsDailyLimit - used) : null}
        problem={!getSmsStatus().configured ? 'Texts are not set up on the server (Hubtel).' : !settings.smsMaster ? 'All texts are switched off in Settings.' : null}
      />
    </div>
  );
}
