'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { HeroPick } from '@/lib/hero-product';
import type { Product } from '@/types/product';
import { HomepagePicturePanel } from '../../HomepagePicturePanel';
import { ProductOrderPanel } from '../../ProductOrderPanel';
import { call } from '../../_ui/call';
import { toast } from '../../_ui/toast';

export function HomepageDesk({ tab, products, picks }: { tab: '' | 'order'; products: Product[]; picks: HeroPick[] }) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  /** Starts the tool again from what is saved. */
  const [round, setRound] = useState(0);
  const save = async (work: () => Promise<unknown>, done: string) => {
    setSaving(true);
    try {
      await work();
      toast.ok(done);
      router.refresh();
    } catch (error) {
      toast.bad(error);
    } finally {
      setSaving(false);
    }
  };
  const shared = { products, saving, onCancel: () => setRound((count) => count + 1) };
  return tab === 'order' ? (
    <ProductOrderPanel {...shared} heroPicks={picks} key={round} onSave={(ids) => void save(() => call('/api/admin/products/order', 'POST', { order: ids }), 'Saved. The shop shows it now.')} />
  ) : (
    <HomepagePicturePanel {...shared} key={round} onSave={(hero) => void save(() => call('/api/admin/homepage', 'PUT', { hero }), hero.length ? 'Saved. The homepage shows it now.' : 'Saved. The site chooses the picture now.')} picks={picks} />
  );
}
