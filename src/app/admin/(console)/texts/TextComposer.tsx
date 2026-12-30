'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { estimateBroadcast, MAX_BROADCAST_CHARS, parseNumberList, personalizeSms, type BroadcastAudience } from '@/lib/sms-broadcast';
import type { SavedBatch } from '@/lib/saved-contacts-db';
import type { SmsCampaign } from '@/lib/sms-broadcast-db';
import { call } from '../../_ui/call';
import { ImportIcon } from '../../_ui/icons';
import { Block, cx, Field, ui, when } from '../../_ui/kit';
import { useAsk } from '../../_ui/Sheet';
import { toast } from '../../_ui/toast';
import { SavedNumbers } from './SavedNumbers';
import styles from './Texts.module.css';

type Counts = { sent: number; failed: number; waiting: number };
const newId = () => (typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `sms-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`);
const people = (count: number) => `${count.toLocaleString('en-GH')} ${count === 1 ? 'person' : 'people'}`;

export function TextComposer({ groups, batches, campaigns, left, problem, importing: first, say }: { groups: { id: BroadcastAudience; label: string; hint: string; count: number }[]; batches: SavedBatch[]; campaigns: SmsCampaign[]; left: number | null; problem: string | null; /** Opens with the pop-up for a file. */ importing: boolean; /** Words written somewhere else, like a discount. */ say: string }) {
  const router = useRouter();
  const { ask, sheet } = useAsk();
  const [to, setTo] = useState<BroadcastAudience>('paid');
  const [importing, setImporting] = useState(first);
  // "Import phone numbers" picked in the search box while this page was open already.
  const [asked, setAsked] = useState(first);
  if (asked !== first) {
    setAsked(first);
    if (first) setImporting(true);
  }
  const showImport = (open: boolean) => {
    setImporting(open);
    if (!open && first) router.replace('/admin/texts', { scroll: false });
  };
  const [numbers, setNumbers] = useState('');
  const [message, setMessage] = useState(say);
  const [going, setGoing] = useState<({ total: number } & Counts) | null>(null);
  const stopped = useRef(false);

  const typed = parseNumberList(numbers);
  const group = groups.find((entry) => entry.id === to)!;
  const saved = groups.find((entry) => entry.id === 'saved')!.count;
  const total = group.count + typed.contacts.length;
  // Names make some texts a little longer; ten letters is a normal first name.
  const { maxLength, segments } = estimateBroadcast(message, ['Emmanuella']);
  const credits = total * segments;
  const blocked = problem ?? (!message.trim() ? 'Write the message' : maxLength > MAX_BROADCAST_CHARS ? 'The message is too long' : !total ? 'Nobody to text' : left !== null && credits > left ? `Today’s limit leaves ${left} texts` : null);

  const send = async (id: string, size: number) => {
    stopped.current = false;
    setGoing({ total: size, sent: 0, failed: 0, waiting: size });
    try {
      for (;;) {
        const counts = await call<Counts>('/api/admin/sms', 'POST', { action: 'next', id });
        setGoing({ total: size, ...counts });
        if (!counts.waiting) {
          toast.ok(`Sent to ${people(counts.sent)}${counts.failed ? `. ${counts.failed} did not go through` : ''}`);
          break;
        }
        if (stopped.current) {
          await call('/api/admin/sms', 'POST', { action: 'stop', id });
          toast.ok(`Stopped. ${people(counts.sent)} got it.`);
          break;
        }
      }
    } catch (error) {
      toast.bad(error);
    } finally {
      setGoing(null);
      router.refresh();
    }
  };
  const start = async (again = false): Promise<void> => {
    const id = newId();
    try {
      const { total: size } = await call<{ total: number }>('/api/admin/sms', 'POST', { action: 'start', id, message: message.trim(), audience: to, numbers, again });
      setMessage('');
      setNumbers('');
      void send(id, size);
    } catch (error) {
      if ((error as { data?: { again?: boolean } }).data?.again) {
        window.setTimeout(() => ask({ title: 'Send the same text again?', body: <p>These same words already went out today. People may get them twice.</p>, yes: 'Send again', danger: true, run: () => start(true) }), 0);
      } else toast.bad(error);
    }
  };
  const keepTyped = async () => {
    try {
      const { message: said } = await call('/api/admin/contacts', 'POST', { action: 'add', numbers });
      toast.ok(said ?? 'Saved');
    } catch (error) { toast.bad(error); }
    router.refresh();
  };
  const askSend = () => ask({
    title: `Text ${people(total)}?`,
    body: <><p>It goes out at once and can’t be taken back. It uses about <b style={{ color: 'var(--ink)' }}>{credits.toLocaleString('en-GH')} texts</b> of your Hubtel credit.</p><p className={ui.note} style={{ whiteSpace: 'pre-wrap', color: 'var(--ink)' }}>{personalizeSms(message, 'Ama')}</p></>,
    yes: 'Send it', run: () => start()
  });

  return (
    <div className={cx(ui.stack, ui.mt)}>
      {problem && <p className={cx(ui.note, ui.noteWarn)}>{problem}</p>}
      {going ? (
        <Block title="Sending…" hint="Keep this page open. If it closes, nobody is texted twice and you can go on later.">
          <progress className={styles.bar} max={going.total} value={going.sent + going.failed} />
          <p style={{ margin: '10px 0 14px' }}>{going.sent} of {going.total} sent{going.failed > 0 && `, ${going.failed} did not go through`}</p>
          <button className={cx(ui.btn, ui.quiet)} onClick={() => { stopped.current = true; }} type="button">Stop</button>
        </Block>
      ) : (
        <>
          <Block action={<button className={cx(ui.btn, ui.quiet, ui.small)} onClick={() => showImport(true)} type="button"><ImportIcon size={18} />Import numbers</button>} title="Who gets it?" tour="text-who">
            <div aria-label="Who gets it" className={styles.groups} role="radiogroup">
              {groups.map((entry) => <button aria-checked={to === entry.id} className={cx(styles.group, to === entry.id && styles.groupOn)} key={entry.id} onClick={() => { setTo(entry.id); if (entry.id === 'saved' && !saved) showImport(true); }} role="radio" type="button"><span><b>{entry.label}</b><small>{entry.id === 'saved' && !saved ? 'Import a file to start' : entry.hint}</small></span>{entry.id !== 'none' && <em>{entry.count.toLocaleString('en-GH')}</em>}</button>)}
            </div>
            <details className={styles.typed} open={to === 'none' || Boolean(numbers)}>
              <summary>Type or paste numbers</summary>
              <textarea aria-label="Phone numbers" className={ui.input} onChange={(event) => setNumbers(event.target.value)} placeholder={'024 123 4567\nAma 055 000 0000'} rows={3} value={numbers} />
              {numbers.trim() && <p className={typed.invalid.length ? ui.wrong : ui.help}>{people(typed.contacts.length)} added{typed.invalid.length > 0 && `. Not Ghana mobile numbers: ${typed.invalid.slice(0, 3).join(', ')}${typed.invalid.length > 3 ? '…' : ''}`}</p>}
              {typed.contacts.length > 0 && <button className={cx(ui.link, styles.keep)} onClick={() => void keepTyped()} type="button">Save {typed.contacts.length === 1 ? 'it' : 'them'} for next time</button>}
            </details>
          </Block>
          <Block title="What does it say?" tour="text-words">
            <Field help="{name} turns into each person’s first name." id="message" label="Message">
              <textarea className={ui.input} id="message" onChange={(event) => setMessage(event.target.value)} placeholder="Hi {name}, new heavy tees are in. See them at redoxdesignx.com" rows={4} value={message} />
            </Field>
            <div className={styles.count}>
              <button className={cx(ui.chip, styles.name)} onClick={() => setMessage((text) => `${text}${text && !text.endsWith(' ') ? ' ' : ''}{name}`)} type="button">+ Name</button>
              <span>{maxLength} letters · {segments || 1} text{segments > 1 ? 's' : ''} each</span>
            </div>
            {segments > 1 && <p className={cx(ui.note, ui.noteWarn)} style={{ marginTop: 10 }}>Over 160 letters costs {segments} times as much. Shorten it if you can.</p>}
          </Block>
          <button className={cx(ui.btn, ui.main)} data-tour="text-send" disabled={Boolean(blocked)} onClick={askSend} type="button">{blocked ?? `Send to ${people(total)}, about ${credits.toLocaleString('en-GH')} texts`}</button>
        </>
      )}

      {!going && <SavedNumbers batches={batches} importing={importing} onDone={() => setTo('saved')} onImport={showImport} total={saved} />}

      {campaigns.length > 0 && (
        <section aria-labelledby="before" className={ui.mt}>
          <div className={ui.sectionTitle}><h2 id="before">Sent before</h2></div>
          <ul className={cx(ui.panel, ui.rows)}>
            {campaigns.map((campaign) => (
              <li className={ui.row} key={campaign.id}>
                <span className={ui.rowMain}>
                  <span style={{ display: 'block', overflowWrap: 'anywhere' }}>{campaign.message}</span>
                  <span className={cx(ui.rowText, ui.rowWrap)} suppressHydrationWarning>{campaign.sent} of {campaign.total} sent{campaign.failed > 0 && `, ${campaign.failed} failed`} · {campaign.audience} · {campaign.madeBy}, {when(campaign.createdAt).replace(/^T/, 't').replace(/^Y/, 'y')}</span>
                </span>
                {campaign.waiting > 0 && !going && !problem && <button className={cx(ui.btn, ui.quiet, ui.small)} onClick={() => void send(campaign.id, campaign.total)} type="button">Go on ({campaign.waiting} left)</button>}
              </li>
            ))}
          </ul>
        </section>
      )}
      {sheet}
    </div>
  );
}
