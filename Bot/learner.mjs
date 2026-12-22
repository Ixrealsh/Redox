// The bot teaches itself, a little at a time.
//
// 1. From finished chats: every few minutes, and only while nobody is chatting,
//    it studies one or two settled conversations. Only the team's own replies
//    (SHOP lines) count as truth; the customer's words and the bot's own answers
//    never become knowledge. Each chat keeps a bookmark, so nothing is read twice.
//    What it learns waits for the team's OK in the admin panel (autolearn=review),
//    is used at once (autolearn=auto), or learning is off (autolearn=off).
// 2. From the website's database: once a day it reads the shop's real orders
//    (best sellers, popular sizes and colours, pickup or delivery) and keeps them
//    as notes it can use when recommending.
import { generateReply } from './ai-provider.mjs';
import { officialNumbers } from './brain.mjs';
import { describeError } from './errors.mjs';

export const LEARN_PROMPT = `You study one WhatsApp chat of REDOX DESIGNX, a Ghanaian streetwear and custom printing shop, to teach the shop's assistant.
Each line starts with CUSTOMER, SHOP (a person on the shop's team) or BOT (the assistant).
Extract only reusable shop knowledge that a SHOP line states clearly: policies, how ordering, delivery, pickup or payment work, custom printing terms, turnaround times, opening hours, materials, sizing or care.
Never extract anything said only by the CUSTOMER or the BOT; prices or stock levels (the website has live data); anything about one specific order, person, phone number, address, date or payment; promises, guesses, jokes or discounts.
Write each answer short, friendly and general, as the shop would say it to any customer.
Return ONLY JSON: {"items":[{"question":"a customer question this answers","answer":"the shop's answer"}]} with at most 3 items. Return {"items":[]} when nothing is reusable, which is common.`;

const MAX_TURNS = 24;
const digitRuns = text => (String(text).match(/\d[\d \-]{5,}\d/g) || []).map(n => n.replace(/\D/g, '')).filter(n => n.length >= 7);

/** Keeps only safe, general items: no order numbers, no personal numbers, sensible length. */
export function usableItems(raw, business = {}) {
  const allowed = officialNumbers(business);
  return (Array.isArray(raw?.items) ? raw.items : []).slice(0, 3).map(item => ({
    question: String(item?.question || '').replace(/\s+/g, ' ').trim(),
    answer: String(item?.answer || '').replace(/\s+/g, ' ').trim(),
  })).filter(({ question, answer }) =>
    question.length >= 6 && question.length <= 200 && answer.length >= 8 && answer.length <= 500
    && !/\bRD[- ]?\d/i.test(question + ' ' + answer)
    && digitRuns(question + ' ' + answer).every(n => allowed.some(a => a.endsWith(n.slice(-9)) || n.endsWith(a.slice(-9)))));
}

/** Notes worked out from the website's order data. */
export function insightNotes(insights) {
  if (!insights || !(insights.orders > 0)) return [];
  const list = (rows, unit = '') => rows.map(r => `${r.name} (${r.count}${unit})`).join(', ');
  const notes = [];
  const days = insights.days || 90;
  if (insights.bestSellers?.length) notes.push({ topic: 'Best sellers', content: `Our best sellers in the last ${days} days: ${list(insights.bestSellers, ' sold')}. Recommend these when someone is unsure, after checking they are in stock.` });
  if (insights.topSizes?.length) notes.push({ topic: 'Popular sizes', content: `The sizes customers order most: ${list(insights.topSizes)}.` });
  if (insights.topColours?.length) notes.push({ topic: 'Popular colours', content: `The colours customers order most: ${list(insights.topColours)}.` });
  if (insights.pickupShare > 0) notes.push({ topic: 'Pickup or delivery', content: `About ${Math.round(insights.pickupShare * 100)}% of customers pick up their order at our store; the rest choose delivery.` });
  if (insights.averageOrder > 0) notes.push({ topic: 'Typical order', content: `A typical order is about GHS ${Math.round(insights.averageOrder)} with ${insights.averageItems || 1} item(s).` });
  return notes;
}

export function startLearner({ brain, whatsapp, config, request, generate = generateReply, env = process.env, now = Date.now, timers = true }) {
  if (!brain || !whatsapp) return { stop() {}, tick: async () => ({ skipped: 'no brain or WhatsApp' }) };
  const everyMs = Math.max(60000, Number(env.LEARN_EVERY_MS) || 5 * 60000);
  const batch = Math.min(5, Math.max(1, Number(env.LEARN_BATCH) || 2));
  const insightsEveryMs = 24 * 3600000;
  let running = false;

  async function status(patch) {
    const current = await brain.learnerStatus().catch(() => ({}));
    const next = { ...current, ...patch, at: now() };
    await brain.setLearnerStatus(next).catch(error => console.warn('[learn] could not save status:', describeError(error)));
    return next;
  }

  async function studyChat(chat, mode) {
    const transcript = chat.turns.slice(-MAX_TURNS).map(t => `${t.who}: ${String(t.content).replace(/\s+/g, ' ').slice(0, 500)}`).join('\n');
    const raw = await generate({ message: transcript, systemPrompt: LEARN_PROMPT, format: 'json', maxTokens: 700, history: [] });
    let saved = 0, repeated = 0;
    for (const item of usableItems(JSON.parse(raw), brain.business())) {
      const near = brain.similar(item.question + ' ' + item.answer);
      if (near && near.score >= 0.45) {
        // Already known. A suggestion seen again in another chat gains weight for the team.
        if (near.note.source === 'suggested') { await brain.seenAgain(near.note.id); repeated++; }
        continue;
      }
      await brain.teach(item.answer, { topic: item.question, source: mode === 'auto' ? 'learned' : 'suggested' });
      saved++;
    }
    return { saved, repeated };
  }

  /** One small step: a couple of chats, and the daily look at the website's data. */
  async function tick({ force = false } = {}) {
    if (running) return { skipped: 'busy' };
    running = true;
    try {
      const mode = brain.settings().autolearn || 'review';
      const result = { studied: 0, saved: 0, repeated: 0 };
      // Customers come first: never learn while someone is being answered.
      const act = whatsapp.activity();
      if (!force && (act.busy || act.queued || now() - act.lastArrival < 2 * 60000)) return { skipped: 'customers are chatting' };
      const before = await brain.learnerStatus().catch(() => ({}));

      if (force || !(now() - (before.insightsAt || 0) < insightsEveryMs)) {
        try {
          const { insights } = await request(config, '/api/integrations/admin?view=insights');
          const notes = insightNotes(insights);
          await brain.replaceInsights(notes);
          Object.assign(result, { insights: notes.length });
          await status({ insightsAt: now(), insights: notes.length });
        } catch (error) { await status({ insightsAt: now(), lastError: 'Website data: ' + describeError(error) }); }
      }

      if (mode !== 'off') {
        for (const chat of whatsapp.studyQueue(batch)) {
          try {
            // No answer from the team in these turns: nothing to learn, no AI call.
            if (chat.shop) Object.entries(await studyChat(chat, mode)).forEach(([k, v]) => { result[k] += v; });
            whatsapp.markStudied(chat.chat, chat.last);
            result.studied++;
          } catch (error) {
            // Left unmarked: it is tried again on a later step.
            await status({ lastError: 'Chat study: ' + describeError(error) });
            break;
          }
        }
      }
      const totals = await brain.learnerStatus().catch(() => ({}));
      // How many chats still have new turns to study: the panel shows the progress.
      let waiting;
      try { waiting = whatsapp.studyQueue(1000).length; } catch { /* only a progress hint */ }
      await status({ lastRun: now(), mode, chatsStudied: (totals.chatsStudied || 0) + result.studied,
        learned: (totals.learned || 0) + result.saved, lastBatch: result, ...(waiting === undefined ? {} : { waiting }), ...(result.studied ? { lastError: '' } : {}) });
      if (result.saved) console.log(`[learn] studied ${result.studied} chat(s), learned ${result.saved} new answer(s)${mode === 'review' ? ' for the team to approve' : ''}`);
      return result;
    } finally { running = false; }
  }

  let timer;
  if (timers) {
    // First step a minute after start, then every few minutes.
    timer = setTimeout(function loop() {
      tick().catch(error => console.warn('[learn] step failed:', describeError(error))).finally(() => { timer = setTimeout(loop, everyMs); timer.unref?.(); });
    }, 60000);
    timer.unref?.();
  }
  return { tick, stop() { clearTimeout(timer); } };
}
