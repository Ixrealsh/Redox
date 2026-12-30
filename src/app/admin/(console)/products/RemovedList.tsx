'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { call } from '../../_ui/call';
import { UndoIcon } from '../../_ui/icons';
import { cx, Thumb, ui, when } from '../../_ui/kit';
import { toast } from '../../_ui/toast';

export function RemovedList({ items }: { items: { id: string; name: string; who: string; at: string; photo: string | null }[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState('');
  const bring = async (id: string, name: string) => {
    setBusy(id);
    try {
      await call(`/api/admin/activity/${id}`);
      toast.ok(`${name} is back`);
      router.refresh();
    } catch (error) { toast.bad(error); } finally { setBusy(''); }
  };
  return (
    <ul className={cx(ui.panel, ui.rows, ui.mt)}>
      {items.map((item) => (
        <li className={ui.row} key={item.id}>
          <Thumb src={item.photo} />
          <span className={ui.rowMain}><span className={ui.rowTitle}>{item.name}</span><span className={ui.rowText} suppressHydrationWarning>Removed by {item.who} · {when(item.at)}</span></span>
          <button className={cx(ui.btn, ui.quiet, ui.small)} disabled={Boolean(busy)} onClick={() => bring(item.id, item.name)} type="button"><UndoIcon size={16} />{busy === item.id ? 'One moment…' : 'Bring back'}</button>
        </li>
      ))}
    </ul>
  );
}
