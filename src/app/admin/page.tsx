import { isDbConfigured } from '@/lib/db';
import { getDbProducts, getDbDrops, getDbCollections, getDbLookbooks, getDbWaitlist } from '@/lib/catalog-db';
import { AdminDashboard } from './AdminDashboard';
import { AdminLogin } from './AdminLogin';
import { cookies } from 'next/headers';
import { isAdminSessionValid } from '@/lib/admin-auth';
import { getHeroPicksOrAutomatic } from '@/lib/homepage-settings-db';

export const metadata = {
  title: 'Admin Console | REDOXDESIGNX',
  description: 'Manage REDOXDESIGNX apparel catalog, releases, and waitlist signups.',
  robots: {
    index: false,
    follow: false
  }
};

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
