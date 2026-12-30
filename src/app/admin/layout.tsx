import type { Metadata, Viewport } from 'next';
import { cookies } from 'next/headers';
import { adminAppIconUrl } from '@/lib/admin-app';
import './_ui/admin.css';

export const metadata: Metadata = {
  title: { default: 'Redox Admin', template: '%s · Redox Admin' },
  description: 'For the REDOXDESIGNX team.',
  robots: { index: false, follow: false },
  // An invite link's secret lives in the address, so no other site is ever told it.
  referrer: 'no-referrer',
  icons: { icon: '/icon?brand=2', shortcut: '/icon1?brand=2', apple: adminAppIconUrl('apple') }
};

const themeNow = async () => ((await cookies()).get('redox_admin_theme')?.value === 'dark' ? 'dark' : 'light');

export async function generateViewport(): Promise<Viewport> {
  return { themeColor: (await themeNow()) === 'dark' ? '#18181a' : '#ffffff', viewportFit: 'cover' };
}

/** The paper every admin screen is drawn on, light or dark as this person chose. */
export default async function AdminLayout({ children }: LayoutProps<'/admin'>) {
  return <div data-admin="" data-theme={await themeNow()}>{children}</div>;
}
