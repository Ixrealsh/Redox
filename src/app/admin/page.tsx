import type { Metadata, Viewport } from 'next';
import { isDbConfigured } from '@/lib/db';
import { getDbProducts, getDbDrops, getDbCollections, getDbLookbooks, getDbWaitlist } from '@/lib/catalog-db';
import { AdminDashboard } from './AdminDashboard';
import { AdminLogin } from './AdminLogin';
import { cookies } from 'next/headers';
import { isAdminSessionValid } from '@/lib/admin-auth';
import { getHeroPicksOrAutomatic } from '@/lib/homepage-settings-db';
import { ADMIN_APP_NAME, ADMIN_MANIFEST_PATH, ADMIN_THEME_COLOR, adminAppIconUrl } from '@/lib/admin-app';

export const metadata: Metadata = {
  title: 'Admin Console | REDOXDESIGNX',
  description: 'Manage REDOXDESIGNX apparel catalog, releases, and waitlist signups.',
  robots: {
    index: false,
    follow: false
  },
  icons: {
    icon: '/icon?brand=2',
    shortcut: '/icon1?brand=2',
    apple: adminAppIconUrl('apple')
  }
};

export const viewport: Viewport = { themeColor: ADMIN_THEME_COLOR };

/**
 * Chrome can offer the install before the console has finished loading. This
 * keeps that offer for the install button instead of letting it slip by.
 */
const INSTALL_OFFER_CATCHER = "window.addEventListener('beforeinstallprompt',function(e){e.preventDefault();window.__redoxInstallOffer=e;});";

export default async function AdminPage({ searchParams }: PageProps<'/admin'>) {
  const cookieStore = await cookies();
  const sessionToken = cookieStore.get('admin_session')?.value;

  if (!sessionToken) {
    return <AdminLogin />;
  }

  if (!isAdminSessionValid(sessionToken)) {
    return <AdminLogin />;
  }

  const isDbConnected = isDbConfigured;
  
  const isCloudinaryConnected = Boolean(
    process.env.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME &&
    process.env.CLOUDINARY_API_KEY &&
    process.env.CLOUDINARY_API_KEY !== 'your_cloudinary_api_key_here' &&
    process.env.CLOUDINARY_API_SECRET &&
    process.env.CLOUDINARY_API_SECRET !== 'your_cloudinary_api_secret_here'
  );

  // Fetch initial datasets (safely falls back to mock files if DB not connected)
  const products = await getDbProducts();
  const drops = await getDbDrops();
  const collections = await getDbCollections();
  const lookbooks = await getDbLookbooks();
  const waitlist = await getDbWaitlist();
  const heroPicks = await getHeroPicksOrAutomatic();
  const { edit } = await searchParams;

  return (
    // The console keeps its dark look whatever theme the visitor picked.
    <div data-admin="" data-theme="dark" style={{ minHeight: '100vh', background: '#050505', color: 'var(--fg)', paddingTop: 'var(--nav-height)' }}>
      {/* Admins only: the app manifest and Home Screen tags exist on this
          signed-in page and nowhere else (React moves them into <head>). The
          manifest is fetched with the session cookie and refuses anyone without it. */}
      <link crossOrigin="use-credentials" href={ADMIN_MANIFEST_PATH} rel="manifest" />
      <meta content="yes" name="apple-mobile-web-app-capable" />
      <meta content="yes" name="mobile-web-app-capable" />
      <meta content={ADMIN_APP_NAME} name="apple-mobile-web-app-title" />
      <meta content="black" name="apple-mobile-web-app-status-bar-style" />
      <script dangerouslySetInnerHTML={{ __html: INSTALL_OFFER_CATCHER }} />
      <AdminDashboard
        isDbConnected={isDbConnected}
        isCloudinaryConnected={isCloudinaryConnected}
        initialProducts={products}
        initialDrops={drops}
        initialCollections={collections}
        initialLookbooks={lookbooks}
        initialWaitlist={waitlist}
        initialHeroPicks={heroPicks}
        openHomepagePicture={edit === 'homepage'}
      />
    </div>
  );
}
