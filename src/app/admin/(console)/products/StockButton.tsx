'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { MinusIcon, PlusIcon } from '@/components/ui/Icons';
import { swatchBackground } from '@/lib/product-display';
import { call } from '../../_ui/call';
import { StockIcon } from '../../_ui/icons';
import { cx, ui } from '../../_ui/kit';
import { Sheet } from '../../_ui/Sheet';
import { toast } from '../../_ui/toast';
import styles from './Product.module.css';

export interface StockSize { color: string; size: string; /** null: there, but not counted. 0: sold out. */ stock: number | null }

/** Changes how many are left without opening the product. */
export function StockButton({ id, name, hex, sizes }: { id: string; name: string; hex: Record<string, string>; sizes: StockSize[] }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button aria-label={`Change the stock of ${name}`} className={cx(ui.btn, ui.quiet, ui.small)} data-tour="stock" onClick={() => setOpen(true)} type="button"><StockIcon size={17} />Stock</button>
      {open && <StockSheet hex={hex} id={id} name={name} onClose={() => setOpen(false)} opened={sizes} />}
    </>
  );
}

function StockSheet({ id, name, hex, opened, onClose }: { id: string; name: string; hex: Record<string, string>; opened: StockSize[]; onClose: () => void }) {
  const router = useRouter();
  // Only what this person changes is sent, so a sale made meanwhile is never undone by saving.
  const [first] = useState(opened);
  const [sizes, setSizes] = useState(opened);
  const colours = [...new Set(first.map((entry) => entry.color))];
  // The colour that needs it most is open first.
  const [colour, setColour] = useState(() => first.filter((entry) => entry.stock !== null).sort((a, b) => a.stock! - b.stock!)[0]?.color ?? colours[0] ?? '');
  const [busy, setBusy] = useState(false);
  const changed = sizes.filter((entry, index) => entry.stock !== first[index]!.stock);
  const put = (index: number, stock: number | null) => setSizes((current) => current.map((entry, at) => (at === index ? { ...entry, stock } : entry)));

  const save = async () => {
    setBusy(true);
    try {
      await call(`/api/admin/products/${encodeURIComponent(id)}`, 'POST', { action: 'stock', sizes: changed });
      toast.ok(`${name}: stock saved`);
      onClose();
      router.refresh();
    } catch (error) {
      toast.bad(error);
      setBusy(false);
    }
  };

  return (
    <Sheet footer={<button className={cx(ui.btn, ui.main)} disabled={busy || !changed.length} onClick={save} type="button">{busy ? 'Saving…' : 'Save'}</button>} onClose={onClose} title={name}>
      <div className={ui.stack}>
        {colours.length > 1 && (
          <div aria-label="Colour" className={ui.chips} role="radiogroup">
            {colours.map((entry) => <button aria-checked={colour === entry} className={cx(ui.chip, colour === entry && ui.chipOn)} key={entry} onClick={() => setColour(entry)} role="radio" type="button"><span className={ui.swatch} style={{ background: swatchBackground(entry, hex[entry]) }} />{entry}{changed.some((size) => size.color === entry) && ' •'}</button>)}
          </div>
        )}
        <ul className={cx(styles.sizes, styles.stockList)}>
          {sizes.map((entry, index) => entry.color === colour && (
            <li key={`${entry.color} ${entry.size}`}>
              <b>{entry.size}</b>
              <input aria-label={`How many ${entry.color} ${entry.size}`} className={cx(ui.input, entry.stock === 0 && styles.out)} inputMode="numeric" onChange={(event) => { const digits = event.target.value.replace(/\D/g, '').slice(0, 6); put(index, digits === '' ? null : Number(digits)); }} onFocus={(event) => event.target.select()} placeholder="In stock" value={entry.stock ?? ''} />
              <button aria-label={`One less ${entry.color} ${entry.size}`} disabled={!entry.stock} onClick={() => put(index, entry.stock! - 1)} type="button"><MinusIcon size={15} /></button>
              <button aria-label={`One more ${entry.color} ${entry.size}`} onClick={() => put(index, (entry.stock ?? 0) + 1)} type="button"><PlusIcon size={15} /></button>
            </li>
          ))}
        </ul>
        <p className={ui.help}>Leave it empty if you don’t count them. 0 means sold out.</p>
      </div>
    </Sheet>
  );
}
