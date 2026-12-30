'use client';

import { useState } from 'react';
import { cx, Field, ui } from '../../_ui/kit';
import { Sheet } from '../../_ui/Sheet';

/** Sending a product back always comes with a reason, so the person knows what to fix. */
export function DeclineSheet({ name, onSend, onClose }: { name: string; onSend: (reason: string) => Promise<void>; onClose: () => void }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Sheet footer={<button className={cx(ui.btn, ui.main)} disabled={busy || !reason.trim()} onClick={() => { setBusy(true); void onSend(reason).finally(() => setBusy(false)); }} type="button">{busy ? 'Sending…' : 'Send it back'}</button>} onClose={onClose} title="What should change?">
      <Field help={`${name} sees this and can fix it.`} id="reason" label="Tell them"><textarea className={ui.input} id="reason" maxLength={300} onChange={(event) => setReason(event.target.value)} placeholder="The photos are dark. Please take them again." value={reason} /></Field>
    </Sheet>
  );
}
