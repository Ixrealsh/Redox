import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { currentStaff } from '@/lib/admin-auth';
import { ADMIN_APP_NAME, ADMIN_MANIFEST_PATH } from '@/lib/admin-app';
import { Shell } from '../_ui/Shell';

export const dynamic = 'force-dynamic';

/** Chrome can offer the install before the page has finished loading. This keeps that offer for the install button. */
const INSTALL_OFFER_CATCHER = "window.addEventListener('beforeinstallprompt',function(e){e.preventDefault();window.__redoxInstallOffer=e;});";

/** The frame around the admin. Each page still checks for itself who may open it (lib/admin-page.ts). */
export default async function ConsoleLayout({ children }: { children: React.ReactNode }) {
  const staff = await currentStaff();
  if (!staff) redirect('/admin/sign-in');
  const theme = (await cookies()).get('redox_admin_theme')?.value === 'dark' ? 'dark' : 'light';
  return (
    <>
      {/* The team only: the app manifest and Home Screen tags exist on signed-in
          pages and nowhere else (React moves them into <head>), and the manifest
          itself refuses anyone without a session. */}
      <link crossOrigin="use-credentials" href={ADMIN_MANIFEST_PATH} rel="manifest" />
      <meta content="yes" name="apple-mobile-web-app-capable" />
      <meta content="yes" name="mobile-web-app-capable" />
      <meta content={ADMIN_APP_NAME} name="apple-mobile-web-app-title" />
      <meta content={theme === 'dark' ? 'black' : 'default'} name="apple-mobile-web-app-status-bar-style" />
      <script dangerouslySetInnerHTML={{ __html: INSTALL_OFFER_CATCHER }} />
      <Shell staff={staff} theme={theme}>{children}</Shell>
    </>
  );
}
