import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAdminSession } from '@/lib/admin-auth';
import {
  answerQuestion,
  deleteNote,
  dismissQuestion,
  getBotSettings,
  getInboxItem,
  listInbox,
  listNotes,
  listQuestions,
  saveBotSettings,
  saveBusiness,
  saveNote,
  updateInboxItem,
  waitingCount,
  type BotInboxItem
} from '@/lib/bot-brain';
import { BotLinkError, callBot, pingBotSync } from '@/lib/bot-link';
import { BUSINESS_FIELDS, MOMO_NETWORKS, businessProblems, cleanBusiness, fillPaidMessage } from '@/lib/bot-messages';
import { createAdminOrder } from '@/lib/create-admin-order';
import { resolveSiteUrl } from '@/lib/site-url';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const DAY = 86400000;
const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const problem = (error: unknown, fallback: string) => reply({ error: error instanceof Error ? error.message : fallback }, error instanceof BotLinkError && error.offline ? 503 : 400);

/** Everything the Bot section shows. The bot's own status is asked for in parallel and never blocks the rest. */
export async function GET(request: Request) {
  const denied = await requireAdminSession(); if (denied) return denied;
  try {
    if (new URL(request.url).searchParams.get('summary') === '1') return reply({ waiting: await waitingCount() });
    const status = callBot('status', {}, { timeoutMs: 3500 }).then((data) => ({ online: true, ...data }), (error: Error) => ({ online: false, error: error.message }));
    const [settings, notes, questions, inbox, bot] = await Promise.all([getBotSettings(), listNotes(), listQuestions(), listInbox(), status]);
    return reply({ ...settings, botUrl: settings.botUrl ? new URL(settings.botUrl).host : '', notes, questions, inbox, bot });
  } catch (error) {
    return problem(error, 'Could not load the bot.');
  }
}

const text = (max: number) => z.string().trim().min(1).max(max);
const id = z.number().int().positive();
const settingsSchema = z.object({
  whatsapp: z.enum(['on', 'off']),
  orders: z.enum(['approve', 'auto']),
  autolearn: z.enum(['review', 'auto', 'off']),
  learn: z.enum(['on', 'off']),
  reminder: z.string().regex(/^\d{1,3}$/, 'Reminder minutes must be a number.'),
  // Empty means the standard wording.
  handoff: z.string().trim().max(1000).refine((value) => value === '' || value.length >= 5, 'Write the full hand-off message, or leave it empty.'),
  away: z.string().trim().max(1000),
  style: z.string().trim().max(1000)
}).partial();

const actionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('settings'), settings: settingsSchema }),
  z.object({ action: z.literal('business'), business: z.record(z.string(), z.string().max(600)) }),
  z.object({ action: z.literal('note.save'), id: id.optional(), topic: text(80), content: text(2000), pinned: z.boolean() }),
  z.object({ action: z.literal('note.delete'), id }),
  z.object({ action: z.literal('question.answer'), id, answer: text(2000), notify: z.boolean() }),
  z.object({ action: z.literal('question.dismiss'), id }),
  z.object({ action: z.literal('inbox.reply'), id, text: text(4000), handBack: z.boolean() }),
  z.object({ action: z.literal('inbox.approve'), id, text: text(4000) }),
  z.object({ action: z.literal('inbox.complete'), id, paymentMethod: z.enum(['MOMO', 'BANK', 'CASH']), momoNetwork: z.enum(MOMO_NETWORKS).optional(), sendSms: z.boolean(), text: text(4000) }),
  z.object({ action: z.literal('inbox.decline'), id, text: text(4000) }),
  z.object({ action: z.literal('inbox.close'), id, handBack: z.boolean() }),
  z.object({ action: z.literal('learn.now') })
]);

const staffTurn = (item: BotInboxItem, content: string) => [...item.history, { role: 'assistant' as const, content }].slice(-14);

export async function POST(request: Request) {
  const denied = await requireAdminSession(); if (denied) return denied;
  const parsed = actionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return reply({ error: parsed.error.issues.map((i) => i.message).join('; ') || 'Check the form and try again.' }, 400);
  const body = parsed.data;
  try {
    switch (body.action) {
      case 'settings': {
        await saveBotSettings(body.settings);
        return reply({ ok: true, synced: await pingBotSync() });
      }
      case 'business': {
        const business = cleanBusiness(Object.fromEntries(Object.entries(body.business).filter(([key]) => (BUSINESS_FIELDS as readonly string[]).includes(key))));
        const problems = businessProblems(business);
        if (problems.length) return reply({ error: problems.join(' ') }, 400);
        await saveBusiness(business);
        return reply({ ok: true, synced: await pingBotSync() });
      }
      case 'note.save': {
        await saveNote({ id: body.id, topic: body.topic, content: body.content, pinned: body.pinned });
        return reply({ ok: true, synced: await pingBotSync() });
      }
      case 'note.delete': {
        await deleteNote(body.id);
        return reply({ ok: true, synced: await pingBotSync() });
      }
      case 'question.answer': {
        const question = await answerQuestion(body.id, body.answer);
        const synced = await pingBotSync();
        let sent = 0;
        let failed = 0;
        if (body.notify) {
          // Customers still waiting (WhatsApp allows replies for 24 hours after their last message).
          for (const waiter of question.waiting.filter((w) => Date.now() - (w.at || 0) < DAY)) {
            try { await callBot('send', { phone: waiter.phone, text: body.answer, resumeIfQuestion: question.id }); sent++; }
            catch { failed++; }
          }
        }
        return reply({ ok: true, synced, sent, failed });
      }
      case 'question.dismiss': {
        await dismissQuestion(body.id);
        return reply({ ok: true });
      }
      case 'learn.now': {
        const result = await callBot('learn', {}, { timeoutMs: 60000 });
        return reply({ ok: true, ...result });
      }
    }

    const item = await getInboxItem(body.id);
    if (!item) return reply({ error: 'That inbox item no longer exists.' }, 404);

    switch (body.action) {
      case 'inbox.reply': {
        await callBot('send', { phone: item.phone, text: body.text, resume: body.handBack });
        await updateInboxItem(item.id, { unread: 0, history: staffTurn(item, body.text), ...(body.handBack ? { status: 'done', note: 'Answered and handed back to the bot.' } : {}) });
        return reply({ ok: true });
      }
      case 'inbox.approve': {
        if (item.kind !== 'order') return reply({ error: 'Only orders can be approved.' }, 400);
        // The bot answers again and waits for this order's payment.
        await callBot('send', { phone: item.phone, text: body.text, resume: true, session: { awaitingPayment: item.id } });
        await updateInboxItem(item.id, { stage: 'awaiting_payment', unread: 0, history: staffTurn(item, body.text), note: 'Approved. Payment details sent.' });
        return reply({ ok: true });
      }
      case 'inbox.complete': {
        if (item.kind !== 'order' || !item.data.input) return reply({ error: 'This item has no order details to create.' }, 400);
        if (item.data.orderRef) return reply({ error: `Order ${item.data.orderRef} was already created for this.` }, 409);
        if (body.paymentMethod === 'MOMO' && !body.momoNetwork) return reply({ error: 'Choose the MoMo network the money came from.' }, 400);
        const input = item.data.input as Record<string, unknown>;
        const orderBody = {
          ...input,
          // One inbox item can only ever make one order, even if the button is pressed twice.
          clientRequestId: `wa-order-${item.id}`,
          paidNow: true,
          paymentMethod: body.paymentMethod,
          momoNetwork: body.paymentMethod === 'MOMO' ? body.momoNetwork : undefined,
          sendSmsNow: body.sendSms && Boolean(input.customerPhone),
          fulfilmentStatus: 'Pending',
          phonePayment: undefined,
          allowOutOfStock: false,
          note: [input.note, 'WhatsApp order (bot)'].filter(Boolean).join(' | ').slice(0, 400)
        };
        const created = await createAdminOrder(new Request('http://admin.internal/api/admin/orders/create', {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(orderBody)
        }), Number(item.data.total), false);
        const result = await created.json();
        if (!created.ok || !result.order) return reply({ error: result.error || 'The order could not be created.' }, created.status || 400);
        // Paid orders always earn their public number (RD-…). It is not the internal id, so it is never guessed.
        const orderRef: string = result.order.orderNumber || '';
        if (!orderRef) {
          await updateInboxItem(item.id, { status: 'done', stage: 'completed', unread: 0, data: { orderRef: 'created' }, note: 'Order created as paid, but it has no order number yet.' });
          return reply({ ok: true, orderRef: 'created', warning: 'The order was created as paid, but it has no order number yet, so the customer was not messaged. Check it in Orders and reply from the inbox.' });
        }
        const message = fillPaidMessage(body.text, orderRef, `${resolveSiteUrl(request)}/track-order?ref=${orderRef}`);
        await updateInboxItem(item.id, { status: 'done', stage: 'completed', unread: 0, data: { orderRef }, note: `Paid by ${body.paymentMethod === 'MOMO' ? `${body.momoNetwork} MoMo` : body.paymentMethod === 'BANK' ? 'bank transfer' : 'cash'}. Order ${orderRef} created.` });
        try {
          await callBot('send', { phone: item.phone, text: message, resume: true, session: { awaitingPayment: null, clearBasket: true } });
          await updateInboxItem(item.id, { history: staffTurn(item, message) });
          return reply({ ok: true, orderRef, smsSent: result.smsSent === true });
        } catch (error) {
          return reply({ ok: true, orderRef, warning: `Order ${orderRef} was created, but the WhatsApp message was not sent: ${error instanceof Error ? error.message : 'unknown error'}` });
        }
      }
      case 'inbox.decline': {
        await callBot('send', { phone: item.phone, text: body.text, resume: true, session: { awaitingPayment: null, clearBasket: true } });
        await updateInboxItem(item.id, { status: 'done', stage: item.kind === 'order' ? 'declined' : item.stage, unread: 0, history: staffTurn(item, body.text), note: 'Declined.' });
        return reply({ ok: true });
      }
      case 'inbox.close': {
        let warning = '';
        if (body.handBack) {
          try { await callBot('resume', { phone: item.phone }); }
          catch (error) { warning = `Marked done, but the bot could not take the chat back: ${error instanceof Error ? error.message : ''}`; }
        }
        await updateInboxItem(item.id, { status: 'done', unread: 0, note: body.handBack ? 'Handed back to the bot.' : 'Marked done.' });
        return reply({ ok: true, ...(warning ? { warning } : {}) });
      }
    }
    return reply({ error: 'Unknown action.' }, 400);
  } catch (error) {
    return problem(error, 'Could not do that.');
  }
}

