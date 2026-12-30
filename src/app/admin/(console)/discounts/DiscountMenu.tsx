'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { CopyIcon, ShareIcon, TrashIcon } from '@/components/ui/Icons';
import type { DiscountRow } from '@/lib/discounts-db';
import { call } from '../../_ui/call';
import { MoreIcon } from '../../_ui/icons';
import { cx, ui } from '../../_ui/kit';
import { Sheet, useAsk } from '../../_ui/Sheet';
import { toast } from '../../_ui/toast';
import { ShareSheet } from './Share';

/** What else can be done with one discount. */
export function DiscountMenu({ discount, texts }: { discount: DiscountRow; texts: boolean }) {
  const router = useRouter();
  const { ask, sheet } = useAsk();
  const [open, setOpen] = useState<'menu' | 'share' | null>(null);
  const live = discount.state === 'running' || discount.state === 'soon';
  const remove = () => {
    setOpen(null);
    ask({
      title: `Remove “${discount.name}”?`, danger: true, yes: 'Remove it',
      body: <p>It leaves this list for good, and nobody can use it any more. Orders that had it stay as they are.</p>,
      run: async () => {
        try {
          await call('/api/admin/discounts', 'POST', { action: 'remove', id: discount.id });
          toast.ok('Removed');
          router.push('/admin/discounts');
          router.refresh();
        } catch (error) { toast.bad(error); }
      }
    });
  };
  return (
    <>
      <button aria-label="More" className={ui.icon} onClick={() => setOpen('menu')} type="button"><MoreIcon size={24} /></button>
      {open === 'menu' && (
        <Sheet onClose={() => setOpen(null)} title={discount.name}>
          <div className={ui.grid1}>
            {live && <button className={cx(ui.btn, ui.quiet)} onClick={() => setOpen('share')} type="button"><ShareIcon size={18} />Tell people about it</button>}
            <Link className={cx(ui.btn, ui.quiet)} href={`/admin/discounts/new?from=${discount.id}`}><CopyIcon size={18} />Make another like it</Link>
            <button className={cx(ui.btn, ui.quiet, ui.risky)} onClick={remove} type="button"><TrashIcon size={18} />Remove</button>
          </div>
        </Sheet>
      )}
      {open === 'share' && <ShareSheet discount={discount} onClose={() => setOpen(null)} texts={texts} />}
      {sheet}
    </>
  );
}
