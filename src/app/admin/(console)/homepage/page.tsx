import type { Metadata } from 'next';
import { staffPage } from '@/lib/admin-page';
import { getDbProducts } from '@/lib/catalog-db';
import { getHeroPicksOrAutomatic } from '@/lib/homepage-settings-db';
import { cx, PageTitle, Tabs, ui, withParams } from '../../_ui/kit';
import { HomepageDesk } from './HomepageDesk';

export const metadata: Metadata = { title: 'Homepage' };

export default async function HomepagePage({ searchParams }: PageProps<'/admin/homepage'>) {
  const [, params] = await Promise.all([staffPage('/admin/homepage', 'shop_look'), searchParams]);
  const tab = params.tab === 'order' ? 'order' : '';
  const [products, picks] = await Promise.all([getDbProducts(), getHeroPicksOrAutomatic()]);
  return (
    <div className={ui.page}>
      <PageTitle hint="What customers see first.">Homepage</PageTitle>
      <Tabs href={(key) => withParams('/admin/homepage', { tab: key })} label="Homepage" on={tab} tabs={[{ key: '', label: 'Big picture' }, { key: 'order', label: 'Which products show first' }]} tour="home-tabs" />
      <div className={cx(ui.mt)} data-tour="home-tool"><HomepageDesk key={tab} picks={picks} products={products} tab={tab} /></div>
    </div>
  );
}
