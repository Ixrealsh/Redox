'use client';

import { useState } from 'react';
import type { BotInboxItem, BotQuestion } from '@/lib/bot-brain';
import {
  approvalMessage,
  DECLINE_MESSAGE,
  itemLines,
  MOMO_NETWORKS,
  paidMessageTemplate,
  paymentLines,
  type BotOrderData
} from '@/lib/bot-messages';
import { ago, DAY, hasPhone, money, showPhone, type BotAct, type BotData } from './bot-panel-shared';
import ds from './DeliverySettingsPanel.module.css';
import styles from './BotPanel.module.css';

type Mode = 'approve' | 'complete' | 'reply' | 'decline';
type Method = 'MOMO' | 'BANK' | 'CASH';
interface Composer { id: number; mode: Mode; text: string; handBack: boolean; method: Method; network: string; sms: boolean }

const KIND: Record<string, { label: string; tone: string }> = {
  order: { label: '🛒 Order', tone: styles.badgeOrder },
  payment: { label: '💰 Payment', tone: styles.badgePay },
  human: { label: '🙋 Wants a person', tone: styles.badgeWarn },
  attention: { label: '⚠️ Needs you', tone: styles.badgeWarn },
  unsupported: { label: '❓ Bot was stuck', tone: styles.badgeWarn },
  off: { label: '🌙 While the bot was off', tone: '' }
};
const STAGE: Record<string, string> = {
  review: 'Needs your go-ahead',
  awaiting_payment: 'Waiting for payment',
  payment_claimed: 'Says they’ve paid',
  completed: 'Order created',
  declined: 'Declined'
};
const METHODS: { key: Method; label: string }[] = [{ key: 'MOMO', label: 'Mobile Money' }, { key: 'BANK', label: 'Bank transfer' }, { key: 'CASH', label: 'Cash' }];

/** Most urgent first: money waiting to be confirmed, then orders to approve, then people waiting. */
function urgency(item: BotInboxItem) {
  if (item.stage === 'payment_claimed' || item.kind === 'payment') return 0;
  if (item.kind === 'order' && (item.stage === 'review' || !item.stage)) return 1;
  if (item.kind === 'human' || item.kind === 'attention' || item.kind === 'unsupported') return 2;
  return 3;
}

export function BotInbox({ data, act, busy, goTeach }: { data: BotData; act: BotAct; busy: string; goTeach: () => void }) {
  const [filter, setFilter] = useState<'open' | 'done'>('open');
  const [composer, setComposer] = useState<Composer | null>(null);
  const [answers, setAnswers] = useState<Record<number, { text: string; notify: boolean }>>({});

  const openItems = data.inbox.filter((item) => item.status === 'open').sort((a, b) => urgency(a) - urgency(b) || b.updated - a.updated);
  const doneItems = data.inbox.filter((item) => item.status !== 'open').sort((a, b) => b.updated - a.updated);
  const openQuestions = data.questions.filter((question) => question.status === 'open');
  const doneQuestions = data.questions.filter((question) => question.status !== 'open');
  const hasPayment = paymentLines(data.business).length > 0;

  const start = (item: BotInboxItem, mode: Mode) => {
    const order = item.data as BotOrderData;
    const text = mode === 'approve' ? approvalMessage(data.business, order)
      : mode === 'complete' ? paidMessageTemplate(item.name, order.fulfilment)
        : mode === 'decline' ? DECLINE_MESSAGE
          : '';
    setComposer({ id: item.id, mode, text, handBack: false, method: 'MOMO', network: data.business.momoNetwork || 'MTN', sms: true });
  };
  const change = (patch: Partial<Composer>) => setComposer((current) => (current ? { ...current, ...patch } : current));

  const submit = async (item: BotInboxItem) => {
    if (!composer || !composer.text.trim()) return;
    const order = item.data as BotOrderData;
    let done: unknown = null;
    if (composer.mode === 'approve') {
      done = await act({ action: 'inbox.approve', id: item.id, text: composer.text }, 'Go-ahead sent. The bot is waiting for their payment and will tell you when they say they’ve paid.');
    } else if (composer.mode === 'complete') {
      if (!window.confirm(`Create a paid order of ${money(order.total)} for ${item.name || showPhone(item.phone)}? Only do this once the money is in your account.`)) return;
      done = await act({
        action: 'inbox.complete', id: item.id, paymentMethod: composer.method,
        momoNetwork: composer.method === 'MOMO' ? composer.network : undefined, sendSms: composer.sms, text: composer.text
      }, (result) => `Order ${result.orderRef} created and the customer has their order number.${result.smsSent ? ' SMS receipt sent too.' : ''}`);
    } else if (composer.mode === 'decline') {
      if (!window.confirm('Decline this and send the message to the customer?')) return;
      done = await act({ action: 'inbox.decline', id: item.id, text: composer.text }, 'Declined, and the customer was told.');
    } else {
      done = await act({ action: 'inbox.reply', id: item.id, text: composer.text, handBack: composer.handBack },
        composer.handBack ? 'Sent. The bot is answering this customer again.' : 'Sent. The bot stays quiet in this chat until you hand it back.');
    }
    if (done) setComposer(null);
  };

  const close = (item: BotInboxItem) =>
    act({ action: 'inbox.close', id: item.id, handBack: true }, 'Marked done. The bot is answering this customer again.');

  const answer = async (question: BotQuestion, waitingNow: number) => {
    const draft = answers[question.id];
    if (!draft?.text.trim()) return;
    const notify = waitingNow > 0 && draft.notify !== false;
    const done = await act({ action: 'question.answer', id: question.id, answer: draft.text, notify }, (result) => [
      'Saved. The bot answers this itself from now on.',
      result.sent ? `Sent to ${result.sent} waiting ${result.sent === 1 ? 'customer' : 'customers'}.` : '',
      result.failed ? `${result.failed} could not be reached (their 24-hour WhatsApp window closed).` : ''
    ].filter(Boolean).join(' '));
    if (done) setAnswers(({ [question.id]: _, ...rest }) => rest);
  };

  const renderComposer = (item: BotInboxItem) => {
    if (!composer || composer.id !== item.id) return null;
    const order = item.data as BotOrderData;
    const sending = busy.endsWith(`:${item.id}`);
    const titles: Record<Mode, string> = {
      approve: 'Give the go-ahead',
      complete: 'Payment received: create the order',
      decline: 'Decline',
      reply: `Reply to ${item.name || showPhone(item.phone)} on WhatsApp`
    };
    return (
      <form className={styles.composer} onSubmit={(event) => { event.preventDefault(); void submit(item); }}>
        <h4>{titles[composer.mode]}</h4>
        {composer.mode === 'approve' && !hasPayment && (
          <p className={styles.warn}>
            You haven’t added your payment details yet, so the message can’t include them.{' '}
            <button className={ds.textButton} onClick={goTeach} style={{ marginTop: 0 }} type="button">Add them in Teach</button>
          </p>
        )}
        {composer.mode === 'complete' && (
          <>
            <p className={styles.hint}>
              Only do this once you see {money(order.total)} in your account. It saves the order as paid, gives it an order number
              and sends the customer the message below.
            </p>
            <div className={styles.row} role="group" aria-label="How they paid">
              {METHODS.map((method) => (
                <button
                  aria-pressed={composer.method === method.key}
                  className={`${ds.chip} ${composer.method === method.key ? ds.chipOn : ''}`}
                  key={method.key}
                  onClick={() => change({ method: method.key })}
                  type="button"
                >
                  {method.label}
                </button>
              ))}
              {composer.method === 'MOMO' && (
                <select aria-label="MoMo network" className={styles.select} onChange={(event) => change({ network: event.target.value })} value={composer.network}>
                  {MOMO_NETWORKS.map((network) => <option key={network} value={network}>{network}</option>)}
                </select>
              )}
            </div>
            <label className={styles.check}>
              <input checked={composer.sms} onChange={(event) => change({ sms: event.target.checked })} type="checkbox" />
              Also text them the receipt by SMS
            </label>
          </>
        )}
        <textarea
          aria-label="Message"
          className={styles.textarea}
          maxLength={4000}
          onChange={(event) => change({ text: event.target.value })}
          placeholder="Write your message…"
          value={composer.text}
        />
        {composer.mode === 'complete' && <p className={styles.hint}>{'{order}'} becomes their order number and {'{track}'} their tracking link.</p>}
        {composer.mode === 'approve' && <p className={styles.hint}>After this, the bot waits for their payment and tells you here when they say they’ve paid.</p>}
        {composer.mode === 'reply' && (
          <label className={styles.check}>
            <input checked={composer.handBack} onChange={(event) => change({ handBack: event.target.checked })} type="checkbox" />
            Hand the chat back to the bot after this message
          </label>
        )}
        <div className={ds.actionsRow}>
          <button className={composer.mode === 'decline' ? ds.danger : ds.primary} disabled={sending || !composer.text.trim()} type="submit">
            {sending ? 'Sending…'
              : composer.mode === 'approve' ? 'Send go-ahead'
                : composer.mode === 'complete' ? `Create paid order · ${money(order.total)}`
                  : composer.mode === 'decline' ? 'Decline and tell them'
                    : 'Send'}
          </button>
          <button className={ds.ghost} onClick={() => setComposer(null)} type="button">Cancel</button>
        </div>
      </form>
    );
  };

  const renderItem = (item: BotInboxItem) => {
    const order = item.data as BotOrderData;
    const kind = KIND[item.kind] || KIND.attention;
    const isOrder = item.kind === 'order';
    const toApprove = isOrder && (item.stage === 'review' || !item.stage);
    const toConfirm = isOrder && (item.stage === 'awaiting_payment' || item.stage === 'payment_claimed');
    const open = item.status === 'open';
    const editing = composer?.id === item.id;
    const working = busy.endsWith(`:${item.id}`);
    return (
      <li className={`${styles.item} ${open && item.unread ? styles.itemNew : ''} ${open ? '' : styles.itemDone}`} key={item.id}>
        <div className={styles.itemHead}>
          <div>
            <strong>{item.title}</strong>
            <div className={styles.who}>
              {item.name ? `${item.name} · ` : ''}
              {hasPhone(item.phone) ? <a href={`tel:${showPhone(item.phone)}`}>{showPhone(item.phone)}</a> : showPhone(item.phone)} · {ago(item.updated)}
            </div>
          </div>
          <div className={styles.badges}>
            {open && item.unread > 0 && <span className={`${styles.badge} ${styles.badgeNew}`}>{item.unread} new</span>}
            <span className={`${styles.badge} ${kind.tone}`}>{kind.label}</span>
            {STAGE[item.stage] && <span className={`${styles.badge} ${item.stage === 'payment_claimed' ? styles.badgePay : ''}`}>{STAGE[item.stage]}</span>}
          </div>
        </div>

        {isOrder && order.items?.length ? (
          <div className={styles.orderBox}>
            <ul>{itemLines(order.items).map((line, index) => <li key={index}>{line}</li>)}</ul>
            <div className={styles.orderLine}>
              <span>{order.fulfilment === 'pickup' ? 'Store pickup' : `Delivery${order.place ? ` to ${order.place}` : ''}`}</span>
              <span>{order.fulfilment === 'pickup' ? 'Free' : order.deliveryFee ? money(order.deliveryFee) : '—'}</span>
            </div>
            <div className={styles.orderTotal}><span>Total</span><span>{money(order.total)}</span></div>
          </div>
        ) : null}

        {item.detail && <p className={styles.detail}>{item.detail}</p>}
        {item.data?.paymentNote && <p className={styles.detail}>💬 {String(item.data.paymentNote)}</p>}
        {item.note && <p className={styles.note}>{item.note}{item.data?.orderRef ? '' : ''}</p>}

        {item.history.length > 0 && (
          <details className={styles.chat}>
            <summary>Recent chat ({item.history.length} messages)</summary>
            <div className={styles.turns}>
              {item.history.slice(-10).map((turn, index) => (
                <div className={`${styles.turn} ${turn.role === 'user' ? styles.turnUser : styles.turnShop}`} key={index}>{turn.content}</div>
              ))}
            </div>
          </details>
        )}

        {open && !editing && (
          <div className={styles.itemActions}>
            {toApprove && <button className={ds.primary} onClick={() => start(item, 'approve')} type="button">Give the go-ahead</button>}
            {toConfirm && <button className={ds.primary} onClick={() => start(item, 'complete')} type="button">Payment received</button>}
            <button className={toApprove || toConfirm ? ds.ghost : ds.primary} onClick={() => start(item, 'reply')} type="button">Reply</button>
            {isOrder && <button className={ds.danger} onClick={() => start(item, 'decline')} type="button">Decline</button>}
            <button className={ds.ghost} disabled={working} onClick={() => void close(item)} type="button">{working ? 'Saving…' : 'Done, bot takes over'}</button>
          </div>
        )}
        {open && renderComposer(item)}
      </li>
    );
  };

  const renderQuestion = (question: BotQuestion) => {
    const waitingNow = question.waiting.filter((waiter) => Date.now() - (waiter.at || 0) < DAY).length;
    const draft = answers[question.id] || { text: '', notify: true };
    const working = busy.endsWith(`:${question.id}`) && busy.startsWith('question');
    if (question.status !== 'open') {
      return (
        <li className={`${styles.item} ${styles.itemDone}`} key={`q${question.id}`}>
          <strong>“{question.question}”</strong>
          <p className={styles.detail}>{question.answer ? `✓ ${question.answer}` : 'Dismissed'}</p>
          <p className={styles.note}>{ago(question.updated)}</p>
        </li>
      );
    }
    return (
      <li className={styles.item} key={`q${question.id}`}>
        <div className={styles.itemHead}>
          <div>
            <strong>“{question.question}”</strong>
            <div className={styles.who}>
              Asked {question.asked} {question.asked === 1 ? 'time' : 'times'} · {ago(question.updated)}
              {waitingNow > 0 ? ` · ${waitingNow} ${waitingNow === 1 ? 'customer is' : 'customers are'} waiting` : ''}
            </div>
          </div>
          <div className={styles.badges}><span className={`${styles.badge} ${styles.badgeWarn}`}>❔ Bot needs an answer</span></div>
        </div>
        {question.context && (
          <details className={styles.chat}>
            <summary>Where it came up</summary>
            <p className={styles.detail}>{question.context}</p>
          </details>
        )}
        <form className={styles.composer} onSubmit={(event) => { event.preventDefault(); void answer(question, waitingNow); }}>
          <textarea
            aria-label={`Answer to: ${question.question}`}
            className={`${styles.textarea} ${styles.textareaShort}`}
            maxLength={2000}
            onChange={(event) => setAnswers((all) => ({ ...all, [question.id]: { ...draft, text: event.target.value } }))}
            placeholder="Write the answer once. The bot remembers it and uses it for everyone who asks."
            value={draft.text}
          />
          {waitingNow > 0 && (
            <label className={styles.check}>
              <input checked={draft.notify !== false} onChange={(event) => setAnswers((all) => ({ ...all, [question.id]: { ...draft, notify: event.target.checked } }))} type="checkbox" />
              Also send this answer to the {waitingNow === 1 ? 'customer' : `${waitingNow} customers`} waiting
            </label>
          )}
          <div className={ds.actionsRow}>
            <button className={ds.primary} disabled={working || !draft.text.trim()} type="submit">{working ? 'Saving…' : 'Answer and teach the bot'}</button>
            <button className={ds.ghost} disabled={working} onClick={() => void act({ action: 'question.dismiss', id: question.id }, 'Question dismissed.')} type="button">Dismiss</button>
          </div>
        </form>
      </li>
    );
  };

  const openCount = openItems.length + openQuestions.length;
  return (
    <section aria-labelledby="bot-inbox-title" className={ds.panel}>
      <div className={ds.cardHead}>
        <div>
          <h3 id="bot-inbox-title">Inbox</h3>
          <p>Orders to approve, payments to confirm, customers who want a person, and questions the bot couldn’t answer.</p>
        </div>
      </div>
      <div className={ds.filterChips} role="group" aria-label="Show">
        <button aria-pressed={filter === 'open'} className={`${ds.chip} ${filter === 'open' ? ds.chipOn : ''}`} onClick={() => setFilter('open')} type="button">
          Needs you <span className={ds.chipCount}>{openCount}</span>
        </button>
        <button aria-pressed={filter === 'done'} className={`${ds.chip} ${filter === 'done' ? ds.chipOn : ''}`} onClick={() => setFilter('done')} type="button">
          Done <span className={ds.chipCount}>{doneItems.length + doneQuestions.length}</span>
        </button>
      </div>

      {filter === 'open' && openCount === 0 && (
        <p className={ds.empty}>All caught up 🎉 The bot handles chats on its own and puts anything that needs you here.</p>
      )}
      {filter === 'done' && doneItems.length + doneQuestions.length === 0 && <p className={ds.empty}>Nothing finished yet.</p>}

      {(filter === 'open' ? openItems : doneItems).length > 0 && (
        <ul className={styles.list}>{(filter === 'open' ? openItems : doneItems).map(renderItem)}</ul>
      )}
      {(filter === 'open' ? openQuestions : doneQuestions).length > 0 && (
        <>
          <div className={styles.sectionTitle} style={{ marginTop: 20 }}>
            <h3>{filter === 'open' ? 'Questions the bot couldn’t answer' : 'Answered questions'}</h3>
            {filter === 'open' && <span>Answer once and it knows for next time</span>}
          </div>
          <ul className={styles.list}>{(filter === 'open' ? openQuestions : doneQuestions).map(renderQuestion)}</ul>
        </>
      )}
    </section>
  );
}
