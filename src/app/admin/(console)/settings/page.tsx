import type { Metadata } from 'next';
import { getShopSettings, getSmsUsage } from '@/lib/admin-settings-db';
import { currentSession } from '@/lib/admin-auth';
import { staffPage } from '@/lib/admin-page';
import { getSmsStatus } from '@/lib/sms';
import { listDevices } from '@/lib/staff-db';
import { roleLabel } from '@/lib/staff-permissions';
import { cx, PageTitle, ui } from '../../_ui/kit';
import { MyAccount } from './MyAccount';
import { ShopSettings } from './ShopSettings';

export const metadata: Metadata = { title: 'Settings' };

export default async function SettingsPage() {
  const staff = await staffPage('/admin/settings');
  const session = await currentSession();
  const [settings, usage, devices] = await Promise.all([getShopSettings(), staff.isOwner ? getSmsUsage() : null, listDevices(staff.id)]);
  // Someone whose alerts were never switched on for the team is told so, instead of waiting for one.
  const getsAlerts = staff.isOwner || settings.alertPaid === 'team' || settings.alertApprove === 'team';
  return (
    <div className={cx(ui.page, ui.narrow)}>
      <PageTitle hint={staff.isOwner ? 'Texts, alerts and your own account.' : `You are on the team as: ${roleLabel(staff)}.`}>Settings</PageTitle>
      <div className={cx(ui.stack, ui.mt)}>
        {usage && <ShopSettings ready={getSmsStatus().configured} settings={settings} usage={usage} />}
        <MyAccount devices={devices} getsAlerts={getsAlerts} here={session?.sessionId ?? ''} staff={staff} />
      </div>
    </div>
  );
}
