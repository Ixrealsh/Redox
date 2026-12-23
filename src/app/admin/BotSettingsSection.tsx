'use client';

import { useState } from 'react';
import { paymentLines } from '@/lib/bot-messages';
import { ago, type BotAct, type BotData } from './bot-panel-shared';
import ds from './DeliverySettingsPanel.module.css';
import styles from './BotPanel.module.css';

const ORDER_MODES = [
  { key: 'approve', title: 'I approve each order', text: 'The bot takes the order, then you give the go-ahead and it sends your payment details.' },
  { key: 'auto', title: 'Send payment details at once', text: 'The bot sends your payment details itself. You only confirm the money arrived.' }
] as const;

type Texts = { handoff: string; style: string; reminder: string };

export function BotSettingsSection({ data, act, busy }: { data: BotData; act: BotAct; busy: string }) {
  const s = data.settings;
  const pick = (): Texts => ({ handoff: s.handoff, style: s.style, reminder: s.reminder });
  const [texts, setTexts] = useState<Texts>(pick);
  const dirty = (Object.keys(texts) as (keyof Texts)[]).some((key) => texts[key] !== s[key]);
  const hasPayment = paymentLines(data.business).length > 0;
  const saving = busy === 'settings:';

  const toggle = (key: 'whatsapp' | 'learn', on: string, off: string) =>
    act({ action: 'settings', settings: { [key]: s[key] === 'off' ? 'on' : 'off' } }, s[key] === 'off' ? on : off);

  const saveTexts = async () => {
    const changed = Object.fromEntries((Object.keys(texts) as (keyof Texts)[]).filter((key) => texts[key] !== s[key]).map((key) => [key, texts[key].trim()]));
    if (await act({ action: 'settings', settings: changed }, (result) => result.synced ? 'Saved. The bot is using it already.' : 'Saved. The bot picks it up within a minute.')) {
      setTexts({ ...texts, ...changed });
    }
  };

  const bot = data.bot;
  const count = (list: string) => list.split(',').filter(Boolean).length;
  const tagged = s.whatsapp === 'off' ? count(s.only) : 0;
  const stopped = count(s.stopped);
  const people = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`;
  return (
    <>
      <section aria-labelledby="bot-behaviour-title" className={ds.panel}>
        <div className={ds.cardHead}>
          <div>
            <h3 id="bot-behaviour-title">How the bot works</h3>
            <p>Changes reach the bot within seconds.</p>
          </div>
        </div>

        <div className={ds.optionCard}>
          <div>
            <strong>Answer customers on WhatsApp</strong>
            <p>When it’s off, the bot sends nothing and everything customers send lands in the Inbox for you.</p>
            {tagged > 0 && <p>Right now it attends only to {people(tagged)} you tagged in Telegram.</p>}
            {stopped > 0 && <p>It never attends to {people(stopped)} you stopped in Telegram.</p>}
          </div>
          <button
            aria-pressed={s.whatsapp !== 'off'}
            className={`${ds.switch} ${s.whatsapp !== 'off' ? ds.switchOn : ''}`}
            disabled={saving}
            onClick={() => void toggle('whatsapp', 'The bot is answering customers again.', 'The bot stopped answering. New messages go to the Inbox.')}
            type="button"
          >
            <span className={ds.switchKnob} />
            <span className={ds.switchLabel}>{s.whatsapp !== 'off' ? 'On' : 'Off'}</span>
          </button>
        </div>

        <div className={ds.optionCard}>
          <div>
            <strong>Save questions it can’t answer</strong>
            <p>They wait in the Inbox. Answer once and the bot knows it for everyone.</p>
          </div>
          <button
            aria-pressed={s.learn !== 'off'}
            className={`${ds.switch} ${s.learn !== 'off' ? ds.switchOn : ''}`}
            disabled={saving}
            onClick={() => void toggle('learn', 'Questions it can’t answer are saved for you again.', 'Questions are no longer saved.')}
            type="button"
          >
            <span className={ds.switchKnob} />
            <span className={ds.switchLabel}>{s.learn !== 'off' ? 'On' : 'Off'}</span>
          </button>
        </div>

        <div className={styles.sectionTitle} style={{ marginTop: 18 }}><h3>New WhatsApp orders</h3></div>
        <div className={`${styles.choice} ${styles.choice2}`} role="radiogroup" aria-label="New WhatsApp orders">
          {ORDER_MODES.map((item) => (
            <button
              aria-checked={(s.orders || 'approve') === item.key}
              className={`${styles.choiceButton} ${(s.orders || 'approve') === item.key ? styles.choiceOn : ''}`}
              disabled={saving}
              key={item.key}
              onClick={() => s.orders !== item.key && void act({ action: 'settings', settings: { orders: item.key } }, `${item.title}: saved.`)}
              role="radio"
              type="button"
            >
              <strong>{item.title}</strong>
              <span>{item.text}</span>
            </button>
          ))}
        </div>
        {s.orders === 'auto' && !hasPayment && (
          <p className={styles.warn} style={{ marginTop: 10 }}>
            Add your payment details in Teach first. Until then, new orders still come to you for the go-ahead.
          </p>
        )}
      </section>

      <section aria-labelledby="bot-words-title" className={ds.panel}>
        <div className={ds.cardHead}>
          <div>
            <h3 id="bot-words-title">What it says</h3>
            <p>Leave a box empty to use the standard wording.</p>
          </div>
        </div>
        <div className={styles.formGroup}>
          <label className={styles.field} htmlFor="bot-handoff">
            <span>When it calls you in</span>
            <textarea className={`${styles.textarea} ${styles.textareaShort}`} id="bot-handoff" maxLength={1000} onChange={(event) => setTexts({ ...texts, handoff: event.target.value })} value={texts.handoff} />
          </label>
          <label className={styles.field} htmlFor="bot-style">
            <span>How it should talk (optional)</span>
            <textarea className={`${styles.textarea} ${styles.textareaShort}`} id="bot-style" maxLength={1000} onChange={(event) => setTexts({ ...texts, style: event.target.value })} placeholder="Friendly and short. Call customers ‘boss’. A little Pidgin is fine." value={texts.style} />
          </label>
          <label className={styles.field} htmlFor="bot-reminder">
            <span>Remind the team about a waiting customer after (minutes, 0 = never)</span>
            <input className={`${ds.input} ${styles.numberInput}`} id="bot-reminder" inputMode="numeric" maxLength={3} onChange={(event) => setTexts({ ...texts, reminder: event.target.value.replace(/\D/g, '') })} value={texts.reminder} />
          </label>
        </div>
        <div className={ds.actionsRow} style={{ marginTop: 14 }}>
          <button className={ds.primary} disabled={!dirty || saving || (texts.handoff.trim().length > 0 && texts.handoff.trim().length < 5) || !texts.reminder} onClick={() => void saveTexts()} type="button">
            {saving ? 'Saving…' : 'Save wording'}
          </button>
          {dirty && <button className={ds.ghost} onClick={() => setTexts(pick())} type="button">Undo changes</button>}
        </div>
      </section>

      <section aria-labelledby="bot-link-title" className={ds.panel}>
        <div className={ds.cardHead}>
          <div>
            <h3 id="bot-link-title"><span className={`${styles.dot} ${bot.online ? styles.dotOn : styles.dotOff}`} />Connection</h3>
            <p>{bot.online ? 'The website and the bot are talking.' : `The bot isn’t reachable: ${bot.error}`}</p>
          </div>
        </div>
        <dl className={styles.kv}>
          <dt>Bot address</dt><dd>{data.botUrl || 'Not known yet. The bot tells the website when it starts.'}</dd>
          {bot.online && (
            <>
              <dt>WhatsApp</dt>
              <dd>{bot.whatsapp.enabled ? `${bot.whatsapp.numbers || 0} ${bot.whatsapp.numbers === 1 ? 'number' : 'numbers'} · ${bot.whatsapp.chats ?? 0} chats remembered` : 'Switched off on this bot'}</dd>
              {bot.whatsapp.enabled && <><dt>Last WhatsApp activity</dt><dd>{ago(bot.whatsapp.lastWebhook ? bot.whatsapp.lastWebhook.at : undefined)}</dd></>}
              {bot.whatsapp.lastSendError && bot.whatsapp.lastSendError.error && (
                <><dt>Last send problem</dt><dd>{bot.whatsapp.lastSendError.error} ({ago(bot.whatsapp.lastSendError.at)})</dd></>
              )}
              {bot.brain && <><dt>Customers (30 days)</dt><dd>{bot.brain.customers30d ?? 0}</dd></>}
              {bot.ai.length > 0 && (
                <>
                  <dt>AI</dt>
                  <dd><ul className={styles.aiList}>{bot.ai.map((line) => <li key={line}>{line}</li>)}</ul></dd>
                </>
              )}
            </>
          )}
        </dl>
      </section>
    </>
  );
}
