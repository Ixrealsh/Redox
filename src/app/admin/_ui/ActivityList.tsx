'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { ActivityRow } from '@/lib/activity';
import { call } from './call';
import { UndoIcon } from './icons';
import { cx, ui, when } from './kit';
import { useAsk } from './Sheet';
import { toast } from './toast';
import styles from './ActivityList.module.css';

/** Who did what, and when. Product changes and anything removed can be put back from here. */
export function ActivityList({ rows, here = false, undo = false, empty = 'Nothing yet.' }: { rows: ActivityRow[]; /** On the page it is about: its name is left out. */ here?: boolean; /** This person may undo. */ undo?: boolean; empty?: string }) {
  const router = useRouter();
  const { ask, sheet } = useAsk();
  const [done, setDone] = useState<string[]>([]);

  const askUndo = (row: ActivityRow) => ask({
    title: row.action.endsWith('_removed') ? 'Bring it back?' : 'Undo this change?',
    body: <><p><b style={{ color: 'var(--ink)' }}>{row.name ?? 'It'}</b> goes back to how it was before {row.who} changed it.</p><Changes row={row} /></>,
    yes: row.action.endsWith('_removed') ? 'Bring it back' : 'Undo it',
    run: async () => {
      try {
        const { message } = await call(`/api/admin/activity/${row.id}`);
        setDone((current) => [...current, row.id]);
        toast.ok(message ?? 'Done');
        router.refresh();
      } catch (error) {
        toast.bad(error);
      }
    }
  });

  if (!rows.length) return <p className={styles.empty}>{empty}</p>;
  return (
    <>
      <ul className={styles.list}>
        {rows.map((row) => (
          <li key={row.id}>
            <div className={styles.line}>
              <div className={styles.text}>
                <p><b>{row.who}</b> {row.what.charAt(0).toLowerCase() + row.what.slice(1)}</p>
                {!here && row.name && row.name !== row.who && <p className={styles.name}>{row.href ? <Link className={ui.link} href={row.href}>{row.name}</Link> : row.name}</p>}
                <Changes row={row} />
                <time dateTime={row.at} suppressHydrationWarning>{when(row.at)}</time>
              </div>
              {row.undone || done.includes(row.id) ? <span className={ui.tag}>Undone</span>
                : undo && row.canUndo && <button className={cx(ui.btn, ui.quiet, ui.small)} onClick={() => askUndo(row)} type="button"><UndoIcon size={16} />{row.action.endsWith('_removed') ? 'Bring back' : 'Undo'}</button>}
            </div>
          </li>
        ))}
      </ul>
      {sheet}
    </>
  );
}

function Changes({ row }: { row: ActivityRow }) {
  if (!row.changes.length) return null;
  return (
    <ul className={styles.changes}>
      {row.changes.map((change) => <li key={change.label}>{change.label}: {change.from && <>{change.from} <span aria-label="to">→</span> </>}<b>{change.to}</b></li>)}
    </ul>
  );
}
