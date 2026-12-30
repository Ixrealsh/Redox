'use client';

import Link from 'next/link';
import { useState } from 'react';
import { CopyIcon, WhatsappIcon } from '@/components/ui/Icons';
import { discountWords, type DiscountFields } from '@/lib/discounts';
import { siteMeta } from '@/lib/metadata';
import { TextIcon } from '../../_ui/icons';
import { cx, Field, onDay, ui } from '../../_ui/kit';
import { Sheet } from '../../_ui/Sheet';
import { toast } from '../../_ui/toast';

const shop = siteMeta.siteUrl.replace(/^https:\/\//, '');

/** What to tell customers: short enough for one text. */
export function shareText({ rule, code, endsAt, newOnly }: DiscountFields): string {
  return [`${discountWords(rule)}${newOnly ? ' on your first order' : ''} at RedoxDesignX.`, code && `Use code ${code}.`, endsAt && `Ends ${onDay(endsAt)}.`, shop].filter(Boolean).join(' ');
}

export function ShareSheet({ discount, texts, onClose }: { discount: DiscountFields; /** May send texts. */ texts: boolean; onClose: () => void }) {
  const [text, setText] = useState(() => shareText(discount));
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      toast.ok('Copied');
    } catch { toast.bad('Press and hold the words to copy them.'); }
  };
  return (
    <Sheet onClose={onClose} title="Tell people about it">
      <div className={ui.form}>
        <Field help="Change it if you like." id="share" label="Message"><textarea className={ui.input} id="share" onChange={(event) => setText(event.target.value)} rows={4} value={text} /></Field>
        <div className={ui.grid1}>
          <a className={cx(ui.btn, ui.main)} href={`https://wa.me/?text=${encodeURIComponent(text)}`} rel="noreferrer" target="_blank"><WhatsappIcon size={19} />Send on WhatsApp</a>
          <button className={cx(ui.btn, ui.quiet)} onClick={() => void copy()} type="button"><CopyIcon size={18} />Copy</button>
          {texts && <Link className={cx(ui.btn, ui.quiet)} href={`/admin/texts?say=${encodeURIComponent(text)}`}><TextIcon size={18} />Text customers</Link>}
        </div>
      </div>
    </Sheet>
  );
}
