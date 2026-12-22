'use client';

import { useState } from 'react';
import type { BotNote } from '@/lib/bot-brain';
import { ago, type BotAct, type BotData } from './bot-panel-shared';
import ds from './DeliverySettingsPanel.module.css';
import styles from './BotPanel.module.css';

const MODES = [
  { key: 'review', title: 'I review first', text: 'What it learns waits here for your OK. Recommended.' },
  { key: 'auto', title: 'Learn on its own', text: 'It uses what it learns straight away. You can still edit or remove it.' },
  { key: 'off', title: 'Don’t learn from chats', text: 'It only knows what you teach it and your sales data.' }
] as const;

function learnResult(result: any): string {
  const r = result?.result || {};
  if (r.skipped) return `Not now: ${r.skipped}. It tries again on its own.`;
  return [
    r.studied ? `Studied ${r.studied} ${r.studied === 1 ? 'chat' : 'chats'}` : 'No new chats to study',
    r.saved ? `found ${r.saved} new ${r.saved === 1 ? 'answer' : 'answers'}` : '',
    r.repeated ? `${r.repeated} confirmed again` : '',
    r.insights !== undefined ? 'sales data refreshed' : ''
  ].filter(Boolean).join(', ') + '.';
}

export function BotLearning({ data, act, busy }: { data: BotData; act: BotAct; busy: string }) {
  const [editing, setEditing] = useState<{ id: number; topic: string; content: string } | null>(null);
  const learner = data.learner;
  const mode = data.settings.autolearn || 'review';
  const suggestions = data.notes.filter((note) => note.source === 'suggested').sort((a, b) => b.uses - a.uses || b.updated - a.updated);
  const insights = data.notes.filter((note) => note.source === 'insight');
  const learned = data.notes.filter((note) => note.source === 'learned' || note.source === 'training').length;

  const approve = (note: BotNote) => act({ action: 'note.save', id: note.id, topic: note.topic, content: note.content, pinned: note.pinned }, 'Approved. The bot uses this answer now.');
  const reject = (note: BotNote) => act({ action: 'note.delete', id: note.id }, 'Removed. The bot won’t use it.');
  const saveEdit = async () => {
    if (!editing?.topic.trim() || !editing.content.trim()) return;
    const done = await act({ action: 'note.save', id: editing.id, topic: editing.topic, content: editing.content, pinned: false }, 'Saved and approved.');
    if (done) setEditing(null);
  };

  return (
    <>
      <section aria-labelledby="bot-learn-title" className={ds.panel}>
        <div className={ds.cardHead}>
          <div>
            <h3 id="bot-learn-title">How the bot learns</h3>
            <p>Little by little, and never while a customer is waiting on it.</p>
          </div>
        </div>
        <ul className={styles.steps}>
          <li><strong>💬 From your answers</strong><span>Every question you answer in the Inbox becomes something it knows for everyone.</span></li>
          <li><strong>📚 From past chats</strong><span>Every few minutes it reads a couple of finished chats where your team replied, and keeps answers worth reusing.</span></li>
          <li><strong>📈 From your sales</strong><span>Once a day it reads your paid orders: best sellers, popular sizes and colours, pickup or delivery.</span></li>
        </ul>

        <div className={styles.stats}>
          <div><strong>{learner.chatsStudied || 0}</strong><span>chats studied</span></div>
          <div><strong>{learned}</strong><span>answers it uses</span></div>
          <div><strong>{learner.waiting ?? '—'}</strong><span>chats left to study</span></div>
          <div><strong>{learner.lastRun ? ago(learner.lastRun) : 'not yet'}</strong><span>last step</span></div>
        </div>
        {learner.lastError && <p className={styles.warn}>Last problem: {learner.lastError}</p>}

        <div className={ds.actionsRow} style={{ marginTop: 12 }}>
          <button className={ds.secondary} disabled={busy === 'learn.now:' || !data.bot.online} onClick={() => void act({ action: 'learn.now' }, learnResult)} type="button">
            {busy === 'learn.now:' ? 'Learning… (up to a minute)' : 'Learn a step now'}
          </button>
          {!data.bot.online && <span className={styles.hint} style={{ alignSelf: 'center' }}>The bot needs to be online for this.</span>}
        </div>

        <div className={styles.sectionTitle} style={{ marginTop: 24 }}><h3>Learning from chats</h3></div>
        <div className={styles.choice} role="radiogroup" aria-label="Learning from chats">
          {MODES.map((item) => (
            <button
              aria-checked={mode === item.key}
              className={`${styles.choiceButton} ${mode === item.key ? styles.choiceOn : ''}`}
              disabled={busy === 'settings:'}
              key={item.key}
              onClick={() => mode !== item.key && void act({ action: 'settings', settings: { autolearn: item.key } }, `${item.title}: saved.`)}
              role="radio"
              type="button"
            >
              <strong>{item.title}</strong>
              <span>{item.text}</span>
            </button>
          ))}
        </div>
      </section>

      <section aria-labelledby="bot-suggest-title" className={ds.panel}>
        <div className={ds.cardHead}>
          <div>
            <h3 id="bot-suggest-title">Learned answers to review {suggestions.length > 0 && <span className={styles.tabCount}>{suggestions.length}</span>}</h3>
            <p>The bot doesn’t use these until you approve them. Edit one to fix the wording, which approves it too.</p>
          </div>
        </div>
        {suggestions.length === 0 ? (
          <p className={ds.empty}>{mode === 'review' ? 'Nothing to review. New answers show up here as the bot reads finished chats.' : mode === 'auto' ? 'It’s learning on its own, so new answers go straight into what it knows (see Teach).' : 'Learning from chats is off.'}</p>
        ) : (
          <ul className={styles.list}>
            {suggestions.map((note) => editing?.id === note.id ? (
              <li className={`${styles.noteRow} ${styles.editing}`} key={note.id}>
                <input aria-label="Question" className={ds.input} maxLength={80} onChange={(event) => setEditing({ ...editing, topic: event.target.value })} value={editing.topic} />
                <textarea aria-label="Answer" className={styles.textarea} maxLength={2000} onChange={(event) => setEditing({ ...editing, content: event.target.value })} value={editing.content} />
                <div className={ds.actionsRow}>
                  <button className={ds.primary} disabled={busy === `note.save:${note.id}`} onClick={() => void saveEdit()} type="button">Save and approve</button>
                  <button className={ds.ghost} onClick={() => setEditing(null)} type="button">Cancel</button>
                </div>
              </li>
            ) : (
              <li className={styles.noteRow} key={note.id}>
                <div className={styles.noteText}>
                  <strong>{note.topic}</strong>
                  <p>{note.content}</p>
                  <div className={styles.noteMeta}>
                    <span>{ago(note.updated)}</span>
                    {note.uses > 0 && <span className={`${styles.badge} ${styles.badgePay}`}>seen in {note.uses + 1} chats</span>}
                  </div>
                </div>
                <div className={styles.noteActions}>
                  <button className={ds.primary} disabled={busy === `note.save:${note.id}`} onClick={() => void approve(note)} type="button">Approve</button>
                  <button className={ds.ghost} onClick={() => setEditing({ id: note.id, topic: note.topic, content: note.content })} type="button">Edit</button>
                  <button className={ds.danger} disabled={busy === `note.delete:${note.id}`} onClick={() => void reject(note)} type="button">Reject</button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="bot-insight-title" className={ds.panel}>
        <div className={ds.cardHead}>
          <div>
            <h3 id="bot-insight-title">What it knows from your sales</h3>
            <p>From your paid orders of the last 90 days{learner.insightsAt ? `, updated ${ago(learner.insightsAt)}` : ''}. It uses these to suggest items, never to promise stock.</p>
          </div>
        </div>
        {insights.length === 0 ? (
          <p className={ds.empty}>Nothing yet. It reads your orders once a day, or press “Learn a step now”.</p>
        ) : (
          <ul className={styles.list}>
            {insights.map((note) => (
              <li className={styles.noteRow} key={note.id}>
                <div className={styles.noteText}><strong>{note.topic}</strong><p>{note.content}</p></div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
