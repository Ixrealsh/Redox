'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { SearchIcon, TrashIcon } from '@/components/ui/Icons';
import type { SavedBatch, SavedContact } from '@/lib/saved-contacts-db';
import { formatLocalPhone } from '@/lib/sms-broadcast';
import { call } from '../../_ui/call';
import { ImportIcon } from '../../_ui/icons';
import { Block, cx, Facts, ui, when } from '../../_ui/kit';
import { Sheet, useAsk } from '../../_ui/Sheet';
import { toast } from '../../_ui/toast';
import styles from './Texts.module.css';

const FIRST_FILES = 4;
const KINDS = '.xlsx,.csv,.txt,.vcf,text/csv,text/plain,text/vcard,text/x-vcard,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const many = (count: number, one = 'number') => `${count.toLocaleString('en-GH')} ${one}${count === 1 ? '' : 's'}`;
/** Saves the numbers in a file, or only reads it. The server decides what a number is. */
const send = <T,>(file: File, save: boolean) => {
  const form = new FormData();
  form.set('file', file);
  if (save) form.set('save', 'yes');
  return call<T>('/api/admin/contacts', 'POST', form);
};

/** Numbers brought in from files. They stay, so they can be texted any time. */
export function SavedNumbers({ total, batches, importing, onImport, onDone }: { total: number; batches: SavedBatch[]; /** The pop-up for a file is open. */ importing: boolean; onImport: (open: boolean) => void; onDone: () => void }) {
  const router = useRouter();
  const { ask, sheet } = useAsk();
  const [text, setText] = useState('');
  const [found, setFound] = useState<{ people: SavedContact[]; total: number } | null>(null);
  const [all, setAll] = useState(false);
  const turn = useRef(0);
  const typed = text.trim();

  useEffect(() => {
    const mine = ++turn.current;
    if (typed.length < 2) return;
    const timer = window.setTimeout(() => {
      call<{ people: SavedContact[]; total: number }>(`/api/admin/contacts?q=${encodeURIComponent(typed)}`, 'GET').then((data) => { if (mine === turn.current) setFound(data); }, (error) => { if (mine === turn.current) toast.bad(error); });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [typed, total]);

  const remove = async (body: Record<string, unknown>) => {
    try {
      const { message } = await call('/api/admin/contacts', 'POST', body);
      toast.ok(message ?? 'Removed');
    } catch (error) { toast.bad(error); }
    router.refresh();
  };
  const people = typed.length >= 2 ? found?.people ?? [] : [];

  return (
    <>
      <Block
        action={<button className={cx(ui.btn, total ? ui.quiet : ui.main, ui.small)} onClick={() => onImport(true)} type="button"><ImportIcon size={18} />Import</button>}
        hint={total ? `${many(total)}, ready every time you text.` : 'Import a file once. The numbers stay here for every time you text.'}
        title="Your saved numbers"
        tour="text-saved"
      >
        {total > 0 && (
          <>
            <div className={ui.search}><SearchIcon size={19} /><input aria-label="Find a saved number" autoComplete="off" className={ui.input} onChange={(event) => setText(event.target.value.slice(0, 60))} placeholder="Find a name or number" type="search" value={text} /></div>
            {typed.length >= 2 ? (
              <ul className={cx(ui.rows, styles.saved)}>
                {people.map((person) => (
                  <li key={person.msisdn}>
                    <span className={ui.rowMain}><b>{person.name || 'No name'}</b><small>{formatLocalPhone(person.msisdn)}</small></span>
                    <button aria-label={`Remove ${person.name || formatLocalPhone(person.msisdn)}`} className={ui.icon} onClick={() => ask({ title: 'Remove this number?', body: <p>{person.name && `${person.name}, `}{formatLocalPhone(person.msisdn)} is not texted with your saved numbers any more.</p>, yes: 'Remove it', danger: true, run: () => remove({ action: 'remove', msisdn: person.msisdn }) })} type="button"><TrashIcon size={18} /></button>
                  </li>
                ))}
                {found && !people.length && <li>Nobody saved matches “{typed}”.</li>}
                {found && found.total > people.length && people.length > 0 && <li><small>And {many(found.total - people.length, 'other')}. Type more to find them.</small></li>}
              </ul>
            ) : (
              <ul className={cx(ui.rows, styles.saved)}>
                {(all ? batches : batches.slice(0, FIRST_FILES)).map((batch) => (
                  <li key={batch.id}>
                    <span className={ui.rowMain}><b>{batch.source}</b><small suppressHydrationWarning>{many(batch.count)} · {batch.addedBy} · {when(batch.addedAt)}</small></span>
                    <button aria-label={`Remove the numbers of ${batch.source}`} className={ui.icon} onClick={() => ask({ title: `Remove ${many(batch.count)}?`, body: <p>Everything that came in with “{batch.source}” goes. Your customers from orders stay.</p>, yes: 'Remove them', danger: true, run: () => remove({ action: 'removeFile', batch: batch.id }) })} type="button"><TrashIcon size={18} /></button>
                  </li>
                ))}
                {!all && batches.length > FIRST_FILES && <li><button className={ui.link} onClick={() => setAll(true)} type="button">Show all {batches.length}</button></li>}
              </ul>
            )}
          </>
        )}
      </Block>
      {importing && <ImportSheet onClose={() => onImport(false)} onDone={onDone} />}
      {sheet}
    </>
  );
}

interface Seen { total: number; fresh: number; known: number; named: number; duplicates: number; invalid: number; wrong: string[]; first: { name: string; phone: string }[] }

/** Choose a file, see what is in it, keep it. */
function ImportSheet({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [seen, setSeen] = useState<Seen | null>(null);
  const [wrong, setWrong] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);

  const look = async (chosen: File | undefined) => {
    if (!chosen || busy) return;
    setFile(chosen);
    setSeen(null);
    setWrong(null);
    setBusy(true);
    try { setSeen(await send<Seen>(chosen, false)); } catch (error) { setWrong((error as Error).message); } finally { setBusy(false); }
  };
  const save = async () => {
    if (!file || busy) return;
    setBusy(true);
    try {
      const { message } = await send(file, true);
      toast.ok(message ?? 'Saved');
      onDone();
      onClose();
      router.refresh();
    } catch (error) {
      setWrong((error as Error).message);
      setBusy(false);
    }
  };

  return (
    <Sheet
      footer={seen && (seen.fresh > 0
        ? <button className={cx(ui.btn, ui.main)} disabled={busy} onClick={() => void save()} type="button">{busy ? 'Saving…' : `Save ${many(seen.fresh)}`}</button>
        : <button className={cx(ui.btn, ui.main)} onClick={() => { onDone(); onClose(); }} type="button">They are all saved already</button>)}
      onClose={onClose}
      title="Import phone numbers"
    >
      <div className={ui.stack}>
        <label
          className={cx(styles.drop, over && styles.dropOver)}
          onDragLeave={() => setOver(false)}
          onDragOver={(event) => { event.preventDefault(); setOver(true); }}
          onDrop={(event) => { event.preventDefault(); setOver(false); void look(event.dataTransfer.files[0]); }}
        >
          <input accept={KINDS} disabled={busy} onChange={(event) => { void look(event.target.files?.[0]); event.target.value = ''; }} type="file" />
          {busy && !seen ? <span aria-hidden="true" className={ui.spin} /> : <ImportIcon size={24} />}
          <b>{busy && !seen ? 'Reading the file…' : file ? file.name : 'Choose a file'}</b>
          <small>{file && !busy ? 'Tap to choose another one' : 'Excel, CSV, phone contacts (.vcf) or a text list'}</small>
        </label>
        {wrong && <p className={cx(ui.note, ui.noteBad)} role="alert">{wrong}</p>}
        {seen && (
          <div role="status">
            <Facts rows={[
              ['New numbers', <b key="new" style={{ fontSize: 17 }}>{seen.fresh.toLocaleString('en-GH')}</b>],
              ['With a name', seen.named ? seen.named.toLocaleString('en-GH') : null],
              ['Saved already', seen.known ? `${seen.known.toLocaleString('en-GH')}, kept once` : null],
              ['Twice in the file', seen.duplicates ? `${seen.duplicates.toLocaleString('en-GH')}, kept once` : null],
              ['Left out', seen.invalid ? `${seen.invalid.toLocaleString('en-GH')}, not Ghana mobile numbers` : null]
            ]} />
            <p className={cx(ui.help, ui.mt)}>The first ones, so you can check them:</p>
            <ul className={styles.first}>{seen.first.map((person) => <li key={person.phone}><span>{person.name || 'No name'}</span><span>{person.phone}</span></li>)}</ul>
            {seen.wrong.length > 0 && <p className={ui.help}>Left out: {seen.wrong.join(', ')}{seen.invalid > seen.wrong.length && '…'}</p>}
          </div>
        )}
        {!file && (
          <details className={styles.typed} style={{ marginTop: 0 }}>
            <summary>Where do I get a file?</summary>
            <Facts rows={[['Android', 'Contacts, then Organise, then Export to file'], ['iPhone', 'Contacts, then Lists, hold a list, then Export'], ['Google Sheets', 'File, then Download, then CSV'], ['Excel', 'Any .xlsx file works as it is']]} />
          </details>
        )}
        <p className={ui.help}>Text only people who gave you their number. Saving costs nothing.</p>
      </div>
    </Sheet>
  );
}
