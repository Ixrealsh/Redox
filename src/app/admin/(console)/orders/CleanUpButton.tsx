'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { CLEANUP_AGE_OPTIONS } from '@/lib/order-cleanup-rules';
import { call } from '../../_ui/call';
import { BroomIcon } from '../../_ui/icons';
import { cx, ui } from '../../_ui/kit';
import { Sheet } from '../../_ui/Sheet';
import { toast } from '../../_ui/toast';

/** Ask Paystack about unpaid checkouts once more, or clear the old ones away. */
export function CleanUpButton({ canClear, canCheck }: { canClear: boolean; canCheck: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [hours, setHours] = useState(24);
  const [busy, setBusy] = useState(false);
  const run = async (body: Record<string, unknown>) => {
    setBusy(true);
    try {
      const { message } = await call('/api/admin/orders', 'POST', body);
      toast.ok(message ?? 'Done');
      setOpen(false);
      router.refresh();
    } catch (error) {
      toast.bad(error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <span className={ui.buttons}>
      {canCheck && <button className={cx(ui.btn, ui.quiet, ui.small)} disabled={busy} onClick={() => run({ action: 'reconcile' })} type="button">{busy && !open ? 'Checking…' : 'Check payments now'}</button>}
      {canClear && <button className={cx(ui.btn, ui.quiet, ui.small)} disabled={busy} onClick={() => setOpen(true)} type="button"><BroomIcon size={17} />Clear old ones</button>}
      {open && (
        <Sheet footer={<button className={cx(ui.btn, ui.main)} disabled={busy} onClick={() => run({ action: 'clearUnconfirmed', kinds: ['failed', 'abandoned', 'unpaid'], olderThanHours: hours })} type="button">{busy ? 'Checking with Paystack…' : 'Clear them'}</button>} onClose={() => { if (!busy) setOpen(false); }} title="Clear old unpaid checkouts">
          <div className={ui.stack}>
            <p style={{ color: 'var(--ink-2)' }}>Each one is checked with Paystack first. If the money did arrive, the order is kept and moves to “To pack”. Real orders are never touched.</p>
            <div className={ui.field}><p className={ui.label}>Older than</p><div className={ui.chips}>{CLEANUP_AGE_OPTIONS.map((option) => <button aria-pressed={hours === option.hours} className={cx(ui.chip, hours === option.hours && ui.chipOn)} key={option.hours} onClick={() => setHours(option.hours)} type="button">{option.label}</button>)}</div></div>
          </div>
        </Sheet>
      )}
    </span>
  );
}
