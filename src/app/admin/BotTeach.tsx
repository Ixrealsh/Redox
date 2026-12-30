'use client';

import { useState } from 'react';
import type { BotNote } from '@/lib/bot-brain';
import {
  BUSINESS_FORM,
  businessProblems,
  cleanBusiness,
  MOMO_NETWORKS,
  paymentLines,
  type BusinessFacts,
  type BusinessField
} from '@/lib/bot-messages';
import { ago, SOURCE_LABEL, type BotAct, type BotData } from './bot-panel-shared';
import ds from './DeliverySettingsPanel.module.css';
import styles from './BotPanel.module.css';

const FIELD = Object.fromEntries(BUSINESS_FORM.flatMap((group) => group.fields).map((field) => [field.key, field]));
type Filter = 'all' | 'mine' | 'learned' | 'insight';
const FILTERS: { key: Filter; label: string; match: (note: BotNote) => boolean }[] = [
  { key: 'all', label: 'Everything', match: () => true },
  { key: 'mine', label: 'Taught by you', match: (note) => note.source === 'admin' || note.source === 'training' },
  { key: 'learned', label: 'Learned from chats', match: (note) => note.source === 'learned' },
  { key: 'insight', label: 'From your sales', match: (note) => note.source === 'insight' }
];

export function BotTeach({ data, act, busy, owner }: { data: BotData; act: BotAct; busy: string; owner: boolean }) {
  const [form, setForm] = useState<BusinessFacts>(() => ({ ...data.business }));
  const [draft, setDraft] = useState({ topic: '', content: '', pinned: false });
  const [editing, setEditing] = useState<{ id: number; topic: string; content: string; pinned: boolean } | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');

  const clean = cleanBusiness(form);
  const dirty = JSON.stringify(clean) !== JSON.stringify(cleanBusiness(data.business));
  const problems = businessProblems(clean);
  const lines = paymentLines(clean);
  const set = (key: BusinessField, value: string) => setForm((current) => ({ ...current, [key]: value }));

  const saveBusiness = async () => {
    if (problems.length) return;
    const saved = await act({ action: 'business', business: clean }, (result) => result.synced ? 'Saved. The bot is using it already.' : 'Saved. The bot picks it up within a minute.');
    if (saved) setForm(clean);
  };

  const notes = data.notes.filter((note) => note.source !== 'suggested');
  const words = search.trim().toLowerCase();
  const matches = FILTERS.find((item) => item.key === filter)?.match ?? (() => true);
  const shown = notes.filter((note) => matches(note) && (!words || `${note.topic} ${note.content}`.toLowerCase().includes(words)));

  const addNote = async () => {
    if (!draft.topic.trim() || !draft.content.trim()) return;
    const done = await act({ action: 'note.save', topic: draft.topic, content: draft.content, pinned: draft.pinned }, 'Taught. The bot uses this from now on.');
    if (done) setDraft({ topic: '', content: '', pinned: false });
  };
  const saveEdit = async () => {
    if (!editing || !editing.topic.trim() || !editing.content.trim()) return;
    const done = await act({ action: 'note.save', ...editing }, 'Updated.');
    if (done) setEditing(null);
  };
  const remove = (note: BotNote) => {
    if (!window.confirm(`Forget “${note.topic}”? The bot will stop using it.`)) return;
    void act({ action: 'note.delete', id: note.id }, 'Forgotten.');
  };

  const input = (key: BusinessField, extra = '') => {
    const field = FIELD[key];
    const props = {
      className: field.long ? `${styles.textarea} ${styles.textareaShort}` : ds.input,
      id: `bot-${key}`,
      maxLength: field.max,
      onChange: (event: { target: { value: string } }) => set(key, event.target.value),
      placeholder: field.placeholder,
      value: form[key] || ''
    };
    return (
      <label className={`${styles.field} ${extra}`} htmlFor={`bot-${key}`} key={key}>
        <span>{field.label}</span>
        {field.long ? <textarea {...props} /> : <input {...props} />}
      </label>
    );
  };
  const network = (key: 'momoNetwork' | 'momo2Network') => (
    <label className={styles.field} htmlFor={`bot-${key}`}>
      <span>Network</span>
      <select className={styles.select} id={`bot-${key}`} onChange={(event) => set(key, event.target.value)} value={form[key] || ''}>
        <option value="">Choose…</option>
        {MOMO_NETWORKS.map((name) => <option key={name} value={name}>{name}</option>)}
      </select>
    </label>
  );

  return (
    <>
      {owner && <section aria-labelledby="bot-pay-title" className={ds.panel}>
        <div className={ds.cardHead}>
          <div>
            <h3 id="bot-pay-title">{BUSINESS_FORM[0].title}</h3>
            <p>{BUSINESS_FORM[0].hint} If a customer is ever given a different number, it didn’t come from the bot.</p>
          </div>
        </div>
        <div className={styles.formGroup}>
          <div className={styles.paymentRow}>{network('momoNetwork')}{input('momoNumber')}{input('momoName')}</div>
          <div className={styles.paymentRow}>{network('momo2Network')}{input('momo2Number')}{input('momo2Name')}</div>
          <div className={styles.fields}>{input('bankName')}{input('bankAccountNumber')}{input('bankAccountName')}</div>
          <div className={styles.fields2}>{input('paymentNote')}{input('cashOnDelivery')}</div>
          <div className={styles.preview}>
            <span className={ds.label}>What customers get when they ask how to pay</span>
            <pre>
              {lines.length
                ? `${lines.length > 1 ? 'You can pay with:\n' : 'Please pay with '}${lines.join('\n')}\n${clean.paymentNote || 'Please use your name as the payment reference.'}`
                : 'Nothing yet. Until you add a number, the bot tells customers that the team will send the payment details.'}
            </pre>
          </div>
        </div>

        <div className={ds.cardHead} style={{ marginTop: 26 }}>
          <div>
            <h3>{BUSINESS_FORM[1].title}</h3>
            <p>{BUSINESS_FORM[1].hint}</p>
          </div>
        </div>
        <div className={styles.fields2}>
          {BUSINESS_FORM[1].fields.map((field) => input(field.key))}
        </div>

        <div className={styles.saveBar}>
          <span>{problems.length ? problems.join(' ') : dirty ? 'You have changes that aren’t saved yet.' : 'All saved. The bot is using these.'}</span>
          <div className={ds.actionsRow}>
            {dirty && <button className={ds.ghost} onClick={() => setForm({ ...data.business })} type="button">Undo changes</button>}
            <button className={ds.primary} disabled={!dirty || problems.length > 0 || busy === 'business:'} onClick={() => void saveBusiness()} type="button">
              {busy === 'business:' ? 'Saving…' : 'Save and teach the bot'}
            </button>
          </div>
        </div>
      </section>}

      <section aria-labelledby="bot-notes-title" className={ds.panel}>
        <div className={ds.cardHead}>
          <div>
            <h3 id="bot-notes-title">What the bot knows</h3>
            <p>Teach it anything customers ask about: policies, sizing tips, how custom orders work. Pinned notes are always in its mind; the rest come up when a question matches.</p>
          </div>
        </div>

        <form className={styles.formGroup} onSubmit={(event) => { event.preventDefault(); void addNote(); }}>
          <div className={styles.fields2}>
            <label className={styles.field} htmlFor="bot-note-topic">
              <span>Topic or question</span>
              <input className={ds.input} id="bot-note-topic" maxLength={80} onChange={(event) => setDraft({ ...draft, topic: event.target.value })} placeholder="Do you deliver on Sundays?" value={draft.topic} />
            </label>
            <label className={`${styles.field} ${styles.fieldWide}`} htmlFor="bot-note-content">
              <span>What the bot should know or say</span>
              <textarea className={`${styles.textarea} ${styles.textareaShort}`} id="bot-note-content" maxLength={2000} onChange={(event) => setDraft({ ...draft, content: event.target.value })} placeholder="No Sunday deliveries. Orders placed on Saturday after 4pm go out on Monday." value={draft.content} />
            </label>
          </div>
          <div className={styles.row} style={{ justifyContent: 'space-between' }}>
            <label className={styles.check}>
              <input checked={draft.pinned} onChange={(event) => setDraft({ ...draft, pinned: event.target.checked })} type="checkbox" />
              Pin it: the bot always keeps this in mind
            </label>
            <button className={ds.primary} disabled={!draft.topic.trim() || !draft.content.trim() || busy === 'note.save:'} type="submit">
              {busy === 'note.save:' ? 'Teaching…' : 'Teach the bot'}
            </button>
          </div>
        </form>

        <div className={styles.sectionTitle} style={{ marginTop: 22 }}>
          <h3>{notes.length} {notes.length === 1 ? 'thing' : 'things'} it knows</h3>
        </div>
        <div className={styles.toolbar}>
          <input aria-label="Search what the bot knows" className={ds.input} onChange={(event) => setSearch(event.target.value)} placeholder="Search…" type="search" value={search} />
        </div>
        <div className={ds.filterChips} role="group" aria-label="Show">
          {FILTERS.map((item) => (
            <button aria-pressed={filter === item.key} className={`${ds.chip} ${filter === item.key ? ds.chipOn : ''}`} key={item.key} onClick={() => setFilter(item.key)} type="button">
              {item.label} <span className={ds.chipCount}>{notes.filter(item.match).length}</span>
            </button>
          ))}
        </div>

        {shown.length === 0 ? (
          <p className={ds.empty}>{notes.length ? 'Nothing matches.' : 'Nothing yet. Teach it your first answer above.'}</p>
        ) : (
          <ul className={styles.list}>
            {shown.map((note) => editing?.id === note.id ? (
              <li className={`${styles.noteRow} ${styles.editing}`} key={note.id}>
                <input aria-label="Topic" className={ds.input} maxLength={80} onChange={(event) => setEditing({ ...editing, topic: event.target.value })} value={editing.topic} />
                <textarea aria-label="What the bot should know" className={styles.textarea} maxLength={2000} onChange={(event) => setEditing({ ...editing, content: event.target.value })} value={editing.content} />
                <div className={styles.row} style={{ justifyContent: 'space-between' }}>
                  <label className={styles.check}>
                    <input checked={editing.pinned} onChange={(event) => setEditing({ ...editing, pinned: event.target.checked })} type="checkbox" />
                    Pinned
                  </label>
                  <div className={ds.actionsRow}>
                    <button className={ds.ghost} onClick={() => setEditing(null)} type="button">Cancel</button>
                    <button className={ds.primary} disabled={busy === `note.save:${note.id}`} onClick={() => void saveEdit()} type="button">Save</button>
                  </div>
                </div>
              </li>
            ) : (
              <li className={styles.noteRow} key={note.id}>
                <div className={styles.noteText}>
                  <strong>{note.pinned ? '📌 ' : ''}{note.topic}</strong>
                  <p>{note.content}</p>
                  <div className={styles.noteMeta}>
                    <span className={styles.badge}>{SOURCE_LABEL[note.source] || note.source}</span>
                    <span>{ago(note.updated)}</span>
                    {note.uses > 0 && <span>· came up {note.uses} {note.uses === 1 ? 'time' : 'times'}</span>}
                  </div>
                </div>
                {note.source === 'insight' ? (
                  <span className={styles.hint}>Updates itself daily</span>
                ) : (
                  <div className={styles.noteActions}>
                    <button className={ds.ghost} onClick={() => setEditing({ id: note.id, topic: note.topic, content: note.content, pinned: note.pinned })} type="button">Edit</button>
                    <button className={ds.danger} disabled={busy === `note.delete:${note.id}`} onClick={() => remove(note)} type="button">Forget</button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
