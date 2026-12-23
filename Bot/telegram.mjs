import { communityAddress, correctedAddress, separateFee, deliveryStep } from './delivery.mjs';
import { aiStatus } from './ai-provider.mjs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { assist, storeRequest } from './assistant.mjs';
import { describeError, errorMessage, logError } from './errors.mjs';
import { createAdminCommands, ADMIN_HELP } from './admin-commands.mjs';
import { humanize } from './voice.mjs';
import { liveShelf, searchStore } from './store-client.mjs';
import { alertKeyboard, createPanel, MENU_KEYBOARD, phoneInCard } from './telegram-panel.mjs';
import { attendAgain, attendance, stopAttending } from './attend.mjs';
import { publicBaseUrl } from './admin-api.mjs';
import { webhookUrl } from './kapso-api.mjs';
import { handleOf, isCustomer, isUserId } from './customer-id.mjs';

export const TELEGRAM_PATH = '/telegram/webhook';
// Telegram sends this with every webhook call, so only Telegram can post updates to the bot.
export const telegramSecret = secret => createHmac('sha256', String(secret || '')).update('telegram-webhook').digest('hex');
// The panel's state is kept in the database too: on a host without a disk it survives restarts.
const STATE_KEY = 'telegram:state';
const KEYBOARD_VERSION = 2;

const START_TEXT = [
  'REDOX control panel 👋',
  'Use the buttons under the message box anytime:',
  '💬 Chats: customers who need you',
  '🛒 Orders & drafts: orders in WhatsApp chats',
  '🔎 Find a number: open any customer (or just send their number here)',
  '🤖 Bot control: turn the bot on or off, choose who it attends to from your chats, or stop it for someone',
  '☰ Menu: website orders, sales, questions, teaching',
  '',
  'In a chat: 🤖 Bot, take over lets the bot handle that customer and answer what is waiting. ✍️ Reply sends your own message. 🧠 Tell the bot what to say has it write one for you to check. 📌 Give the bot instructions tells it how to handle that person.',
  '❓ When the bot asks you something, reply to that message. It tells the customer in its own words.',
  'Reply to any alert or chat card to answer that customer on WhatsApp.',
  '',
  'To prepare an order here, paste or type the customer’s details. Reply to an earlier message to continue that customer’s chat. 📖 All commands is in the menu.',
].join('\n');
const helpText = whatsapp => 'Send any question or order ID or name.\nReply to an earlier message to continue that customer’s chat.\n/newcustomer + message: another customer\n/ai: models and limits\n/retry: retry a failed request\n/draft: review delivery details\n/separate: pay station delivery separately\n/included: include the station fee\n/copy: last reply\n/cancel: cancel draft\n/reset: clear conversation\n\nConfirm the customer’s delivery location and your payment receipt before saving.' + (whatsapp ? '\n\nWhatsApp (the buttons do all of this too):\n/menu: the control panel\nSend a number: open that customer\n/wa: recent chats\n/wa number: copy a chat here to prepare an order\n/wasay number message: answer on WhatsApp\nReply to a WhatsApp alert: answer that customer\n/wabot number: hand the chat back to the bot\n/wahold number: stop the bot attending to that person\n/wastatus: webhook and delivery health' : '') + '\n\n' + ADMIN_HELP;

/** Keeps the saved state small: the last few hundred message links, and only the conversations they use. */
export function tidyState(state) {
  for (const map of [state.waAlerts, state.waAlertQuestions]) {
    const keys = Object.keys(map || {});
    for (const k of keys.slice(0, Math.max(0, keys.length - 300))) delete map[k];
  }
  for (const u of Object.values(state.users || {})) {
    const threads = Object.keys(u.messageThreads || {});
    for (const k of threads.slice(0, Math.max(0, threads.length - 150))) delete u.messageThreads[k];
    const keep = new Set([u.activeThread, ...Object.values(u.messageThreads || {})]);
    for (const k of Object.keys(u.conversations || {})) if (!keep.has(k)) delete u.conversations[k];
    for (const c of Object.values(u.conversations || {})) if (c.history?.length > 30) c.history = c.history.slice(-30);
  }
  if (state.recentUpdates?.length > 200) state.recentUpdates = state.recentUpdates.slice(-200);
  return state;
}

// Telegram shows *bold* through HTML. Everything else is escaped.
const escapeHtml = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const toHtml = text => escapeHtml(text).replace(/\*([^*\n]{1,80})\*/g, '<b>$1</b>');

export function splitReply(text, limit = 3900) {
  const chunks = [];
  let rest = String(text);
  while (rest.length > limit) {
    let end = rest.lastIndexOf('\n', limit);
    if (end < limit / 2) end = rest.lastIndexOf(' ', limit);
    if (end < limit / 2) end = limit;
    if (/[\uD800-\uDBFF]/.test(rest[end - 1])) end--;
    chunks.push(rest.slice(0, end)); rest = rest.slice(end);
  }
  if (rest) chunks.push(rest);
  return chunks;
}

export function previewText(p) {
  const i = p.input;
  return [
    'Your order',
    `Name: ${i.customerName}`, `Phone: ${i.customerPhone || 'None provided'}`, ...(i.customerEmail ? [`Email: ${i.customerEmail}`] : []),
    ...p.items.map((item, n) => `${n + 1}. ${item.productName}, ${item.color}, ${item.size} × ${item.quantity}: GHS ${item.lineTotal.toFixed(2)}`),
    ...(i.deliveryMode === 'pickup' ? ['Pickup'] : [
      `Delivery: ${i.deliveryMode === 'outside-accra' ? 'Station' : i.deliveryMode === 'relay' ? 'Rider' : 'Standard'}${i.deliveryMethod === 'urgent' ? ' (express)' : ''}`,
      `Address: ${i.shippingAddress}, ${i.shippingCity}`,
      ...(i.relayDigital ? [`GPS: ${i.relayDigital}`] : [])
    ]),
    ...(i.extras || []).map(e => `${e.label}: GHS ${e.amount.toFixed(2)}`),
    ...(p.discount ? [`Discount: GHS ${p.discount.toFixed(2)}`] : []),
    ...(p.separateDelivery ? ['Delivery payable separately. We’ll call to arrange it.'] : i.deliveryMode !== 'pickup' ? [`Delivery fee: GHS ${p.deliveryFee.toFixed(2)}`] : []), `Total: GHS ${p.total.toFixed(2)}`,
    `Payment method: ${i.paymentMethod}${i.momoNetwork ? ` (${i.momoNetwork})` : ''}`,
    ...(i.note ? [`Note: ${i.note}`] : []),
    'Does everything look right?'
  ].join('\n');
}

export function createTelegramHandler({ state, save, api, config, adminIds, whatsapp, brain, assistant = assist, request = storeRequest, writer }) {
  const admin = createAdminCommands({ brain, whatsapp, request, config, shelf: () => liveShelf(config, searchStore, 0) });
  const panel = createPanel({ api, state, save, whatsapp, brain, admin, writer, help: () => helpText(whatsapp) });
  const send = async (chat, text, keyboard, replyTo, remember = async () => {}) => {
    // Same voice as WhatsApp. "Copy reply" keeps *bold* so it pastes straight into WhatsApp.
    const chunks = splitReply(humanize(text) || String(text));
    for (let n = 0; n < chunks.length; n++) {
      const part = chunks[n];
      const buttons = [];
      if (part.length <= 256) buttons.push([{ text: 'Copy reply', copy_text: { text: part } }]);
      if (n === chunks.length - 1 && keyboard) buttons.push(...keyboard);
      const body = { chat_id: chat, text: part, link_preview_options: { is_disabled: true }, ...(replyTo ? { reply_parameters: { message_id: replyTo, allow_sending_without_reply: true } } : {}), ...(buttons.length ? { reply_markup: { inline_keyboard: buttons } } : {}) };
      const bold = /\*[^*\n]+\*/.test(part);
      let sent;
      try { sent = await api('sendMessage', bold ? { ...body, text: toHtml(part), parse_mode: 'HTML' } : body); }
      catch (error) { if (!bold) throw error; sent = await api('sendMessage', { ...body, text: part.replace(/\*([^*\n]+)\*/g, '$1') }); }
      if (sent?.message_id) await remember(sent.message_id);
    }
  };
  return async update => {
    const callback = update.callback_query;
    const message = callback?.message || update.message;
    const sender = callback?.from || message?.from;
    if (!message || message.chat?.type !== 'private' || !adminIds.includes(String(sender?.id)) || String(message.chat.id) !== String(sender.id)) return;
    const chat = message.chat.id;
    const owner = state.users[chat] ||= {};
    let text = message.text?.trim();
    const fresh = !callback && /^\/newcustomer(?:@\w+)?(?:\s|$)/i.test(text || '');
    owner.conversations ||= {};
    owner.messageThreads ||= {};
    // Confirm buttons for website changes and learning offers.
    if (callback && /^(?:adm|admx|learn|nolearn):/.test(callback.data || '')) {
      await api('answerCallbackQuery', { callback_query_id: callback.id }).catch(() => {});
      const done = await admin.callback(callback.data);
      return send(chat, done.text);
    }
    // Copies a WhatsApp chat here, to prepare an order for that customer with the order tools.
    async function importChat(phone, replyTo) {
      const s = whatsapp.chat(phone);
      if (!s.history?.length) return send(chat, 'No recent messages for this number.');
      const key = randomBytes(8).toString('hex');
      owner.activeThread = key;
      owner.conversations[key] = { history:s.history, draft:s.draft, selectedLocation:s.selectedLocation };
      if (replyTo) owner.messageThreads[replyTo] = key;
      await save();
      const recent = s.history.slice(-6).map(m => (m.role === 'user' ? 'Customer' : 'Shop') + ' — ' + m.content.slice(0,350));
      return send(chat, ['WhatsApp ' + phone + (s.name ? ' · ' + s.name : '') + ' · private copy', ...recent,
        'Check existing orders and payment before saving. ' + (s.selectedLocation ? 'Use /draft to review.' : 'Continue here to prepare the order.'),
        `To answer them on WhatsApp: /wasay ${phone} your message`].join('\n'),
        undefined, replyTo, async mid => { owner.messageThreads[mid] = key; await save(); });
    }
    // The control panel's buttons.
    if (callback && /^p:/.test(callback.data || '')) {
      await api('answerCallbackQuery', { callback_query_id: callback.id }).catch(() => {});
      const out = await panel.callback(chat, callback);
      if (out?.prep && whatsapp) return importChat(out.prep);
      if (out?.mydraft) {
        const s = owner.conversations[owner.activeThread];
        if (!s?.pending) return send(chat, 'No order is being prepared here right now.');
        return send(chat, previewText(s.pending.preview), [[{ text: 'Customer confirmed all details', callback_data: `customer:${s.pending.nonce}` }], [{ text: 'Cancel', callback_data: `cancel:${s.pending.nonce}` }]]);
      }
      return;
    }
    if (!callback && /^\/(?:start|help)(?:@\w+)?$/i.test(text || '')) {
      await panel.clearMode(chat);
      await api('sendMessage', { chat_id: chat, text: START_TEXT, reply_markup: MENU_KEYBOARD, link_preview_options: { is_disabled: true } });
      await panel.show(chat, undefined, await panel.menuView());
      return;
    }
    if (!callback && text?.startsWith('/')) {
      const done = await admin.handle(text);
      if (done) return send(chat, done.text, done.keyboard);
    }
    if (whatsapp && !callback && text) {
      const note = value => api('sendMessage', { chat_id: chat, text: value, link_preview_options: { is_disabled: true } });
      const toWhom = phone => { const c = whatsapp.info?.(phone); return isUserId(phone) ? [c?.name, handleOf(c || { phone })].filter(Boolean).join(' · ') : 'WhatsApp +' + phone; };
      const relay = async (phone, body) => {
        try {
          await whatsapp.sendTo(phone, body);
          return api('sendMessage', { chat_id: chat, text: `✅ Sent to ${toWhom(phone)}.\nThe bot keeps helping in this chat. Tap ⛔ if it should stay out.`, link_preview_options: { is_disabled: true },
            reply_markup: { inline_keyboard: [[{ text: '👀 Open chat', callback_data: 'p:c:' + phone }, { text: '⛔ Stop attending', callback_data: 'p:h:' + phone }]] } });
        } catch (error) { return note(`❌ Not sent to ${toWhom(phone)}: ${error.message}`); }
      };
      // Replying to a WhatsApp alert or chat card answers that customer directly. After a restart the
      // link may be gone; the alert's own text still says who it is about.
      const replied = message.reply_to_message;
      const alertPhone = replied && (state.waAlerts?.[replied.message_id] || (!owner.messageThreads[replied.message_id] && (whatsapp.info?.(phoneInCard(replied.text))?.phone || phoneInCard(replied.text))));
      if (alertPhone && !text.startsWith('/')) {
        await panel.clearMode(chat);
        // The bot asked: the reply is for the bot, which tells the customer in its own words.
        if (/^❓/.test(replied.text || '')) await panel.answerBot(chat, undefined, alertPhone, text);
        else await relay(alertPhone, text);
        // The customer asked something the bot could not answer: offer to teach it.
        const questionId = state.waAlertQuestions?.[message.reply_to_message.message_id];
        if (questionId && brain) { const offer = admin.offerLearning(questionId, text); return send(chat, offer.text, offer.keyboard); }
        return;
      }
      const command = /^\/(wasay|wabot|wahold|wastatus)(?:@\w+)?(?:\s+\+?(\d{7,15}|@[\w.]{3,35}))?(?:\s+([\s\S]+))?$/i.exec(text);
      if (command) {
        const [, name, typed, body] = command;
        const phone = whatsapp.info?.(typed)?.phone || (typed?.startsWith('@') ? '' : typed);
        const verb = name.toLowerCase();
        if (verb === 'wastatus') {
          const st = whatsapp.status();
          const ago = at => at ? `${Math.max(0, Math.round((Date.now() - at) / 60000))} min ago` : 'never';
          return note(['WhatsApp status',
            'Numbers: ' + st.numbers.join(', '),
            'Last webhook: ' + (st.lastWebhook ? `${ago(st.lastWebhook.at)} (${st.lastWebhook.event})` : 'never — check the Kapso webhook'),
            'Last delivery problem: ' + (st.lastSendError ? `${ago(st.lastSendError.at)} to ${st.lastSendError.to}: ${st.lastSendError.error}` : 'none'),
            `Waiting replies: ${st.queued} · Recent chats: ${st.chats}`,
            ...(st.testSenders.length ? ['Test mode: only answering ' + st.testSenders.join(', ')] : [])].join('\n'));
        }
        if (!phone) return note(`Use /${verb} followed by the number with country code, e.g. /${verb} 233240000000${verb === 'wasay' ? ' Hello!' : ''}`);
        if (verb === 'wasay') return body?.trim() ? relay(phone, body.trim()) : note('Add the message after the number.');
        if (brain) { try { await (verb === 'wabot' ? attendAgain : stopAttending)(brain, phone); } catch (error) { return note('❌ ' + error.message); } }
        const done = verb === 'wabot' ? whatsapp.resume(phone) : whatsapp.pause(phone);
        if (!done && !brain) return note('No recent WhatsApp chat with that number.');
        return note(verb === 'wabot' ? `🤖 The bot is attending to ${toWhom(phone).replace('WhatsApp ', '')} again.` : `⛔ The bot does not attend to ${toWhom(phone).replace('WhatsApp ', '')} until you send /wabot ${typed}. Reply to their alerts or use /wasay to answer.`);
      }
    }
    if (whatsapp && !callback && /^\/wa(?:\s|$)/i.test(text || '')) {
      const typed = text.slice(3).trim().replace(/^\+/, '');
      const phone = whatsapp.info?.(typed)?.phone || typed;
      if (!phone) {
        const label = s => s.needsReview ? '⚠️ delivery issue' : s.paused ? (s.pauseReason === 'order' ? '🛒 order to finish' : '🙋 with staff') : '🤖 bot';
        const rows = whatsapp.list().map(({phone,session:s}) => `${s.name ? s.name + ' · ' : ''}${isUserId(phone) ? handleOf({ phone, username: s.username }) : phone} · ${label(s)}`);
        return send(chat, rows.length ? rows.join('\n') + '\nSend a number to open that chat with buttons, or tap 💬 Chats.' : 'No WhatsApp chats in the last week.');
      }
      if (!isCustomer(phone)) return send(chat, 'Use /wa followed by the number with country code.');
      return importChat(phone, message.message_id);
    }
    // The panel: the menu keyboard, a step started with a button, or a customer's number.
    // A reply to a message of an order being prepared here stays with that order.
    if (!callback && text && !(message.reply_to_message && owner.messageThreads[message.reply_to_message.message_id])) {
      const preparing = owner.conversations[owner.activeThread];
      const phoneWanted = !!preparing?.history?.length && /\bphone\b/i.test(preparing.lastReply || '');
      if (await panel.message(chat, message, { phoneWanted })) return;
    }
    // Old mixed-customer history cannot safely identify a particular customer.
    delete owner.session;
    delete owner.active;
    delete owner.sessions;
    let thread = owner.activeThread;
    let quoted;
    if (callback) {
      await api('answerCallbackQuery', { callback_query_id: callback.id }).catch(() => {});
      const nonce = String(callback.data || '').split(':')[1];
      thread = nonce && Object.keys(owner.conversations).find(key => owner.conversations[key].pending?.nonce === nonce || owner.conversations[key].locationChoice?.nonce === nonce);
      if (!thread) return send(chat, 'This preview is no longer active. Prepare the order again.');
    } else if (!fresh && message.reply_to_message) {
      thread = owner.messageThreads[message.reply_to_message.message_id];
      quoted = message.reply_to_message.text?.trim();
      if ((!thread || !owner.conversations[thread]) && !quoted) return send(chat, 'Please paste the earlier details.', undefined, message.message_id);
    }
    if (fresh || !thread || !owner.conversations[thread]) {
      thread = randomBytes(8).toString('hex');
      owner.conversations[thread] = { history: [] };
      if (quoted) owner.messageThreads[message.reply_to_message.message_id] = thread;
    }
    owner.activeThread = thread;
    const session = owner.conversations[thread];
    const remember = async id => { owner.messageThreads[id] = thread; await save(); };
    const say = (chatId, value, keyboard) => send(chatId, value, keyboard, message.message_id, remember);
    const reviewCommunity = async (choice, location) => {
      choice.selected = location;
      choice.nonce = randomBytes(8).toString('hex');
      const { area, landmark } = choice.community;
      choice.address = [location.town.toLowerCase().includes(area.toLowerCase()) ? '' : area, landmark].filter(Boolean).join(', ');
      const address = [location.town, choice.address, location.city, location.region].filter(Boolean).join(', ');
      const existing = session.selectedLocation || session.draft?.customerName;
      session.lastReply = 'Is this the delivery address?\n' + address;
      const buttons = [[{ text: existing ? 'Confirmed for current draft' : 'Confirm address', callback_data: 'locyes:' + choice.nonce }]];
      if (existing) buttons.push([{ text: 'Confirmed for new customer', callback_data: 'locnew:' + choice.nonce }]);
      buttons.push([{ text: 'Wrong location', callback_data: 'locno:' + choice.nonce }]);
      await save();
      return say(chat, session.lastReply, buttons);
    };
    async function reviewLocation(choice, index) {
      const location = choice.locations[Number(index)];
      if (!location || !/^\d+$/.test(index || '')) return say(chat, 'Choose a listed location.');
      if (choice.separateDelivery && location.deliveryMode !== 'outside-accra') {
        return say(chat, 'Separate payment is only available for station delivery. Please check the location.');
      }
      if (choice.community) return reviewCommunity(choice, location);
      choice.selected = location;
      choice.nonce = randomBytes(8).toString('hex');
      session.lastReply = ['Is this where you want it delivered?', 'Town/area: ' + location.town,
        choice.address && 'Address: ' + choice.address, location.city && 'City: ' + location.city,
        'Region: ' + location.region, choice.separateDelivery ? 'Delivery payable separately.' : 'Delivery: ' + location.deliveryMode
      ].filter(Boolean).join('\n');
      await save();
      return say(chat, session.lastReply, [[{text:'Customer confirmed this location',callback_data:'locyes:'+choice.nonce}],
        [{text:'Wrong location',callback_data:'locno:'+choice.nonce}]]);
    }
    if (message.message_id) await remember(message.message_id);
    await save();
    if (callback) {
      const [action, nonce, index] = String(callback.data || '').split(':');
      const choice = session.locationChoice;
      if (choice?.nonce === nonce) {
        if (action === 'loc') {
          return reviewLocation(choice, index);
        }
        if (action === 'locnew' && choice.community && choice.selected) {
          delete session.locationChoice;
          thread = owner.activeThread = randomBytes(8).toString('hex');
          const lastReply = 'What name and phone number should we use?';
          owner.conversations[thread] = {
            selectedLocation: { ...choice.selected, confirmed: true },
            draft: { shippingAddress: choice.address },
            history: [{ role: 'assistant', content: session.lastReply }, { role: 'assistant', content: lastReply }],
            lastReply
          };
          await save();
          return say(chat, lastReply);
        }
        if (action === 'locyes' && choice.selected) {
          if (session.draft) { delete session.draft.shippingAddress; delete session.draft.separateDelivery; }
          session.selectedLocation = { ...choice.selected, confirmed: true };
          if (choice.separateDelivery) (session.draft ||= {}).separateDelivery = true;
          if (choice.address) {
            (session.draft ||= {}).shippingAddress = choice.address;
            delete session.locationChoice;
            await save();
            return processMessage('/draft');
          }
          session.history.push({ role: 'assistant', content: `Customer confirmed delivery location: ${choice.selected.town}, ${choice.selected.city || ''}, ${choice.selected.region}.` });
          session.lastReply = 'Got it. Which street, landmark or station should we use?';
          session.history.push({ role: 'assistant', content: session.lastReply });
          delete session.locationChoice; await save();
          return say(chat, session.lastReply);
        }
        if (action === 'locno') { delete session.locationChoice; await save(); return say(chat, 'Send the correct town/area and region. Add a nearby city if possible.'); }
        return say(chat, 'Choose and confirm the location first.');
      }
      const pending = session.pending;
      if (!pending || pending.nonce !== nonce) return say(chat, 'This preview is no longer active. Prepare the order again.');
      if (action === 'cancel') { delete session.pending; delete session.payLater; delete session.draft; delete session.selectedLocation; await save(); return say(chat, 'Order draft cancelled.'); }
      if (action === 'customer' || (action === 'paid' && pending.customerConfirmed)) {
        pending.customerConfirmed = true;
        await save();
        const { input, total } = pending.preview;
        const buttons = [];
        if (input.customerPhone) buttons.push([{ text: 'Paid - place order and send SMS', callback_data: `sms:${nonce}` }]);
        if (pending.preview.smsChoice) buttons.push([{ text: 'Paid - place order without SMS', callback_data: `silent:${nonce}` }]);
        buttons.push([{ text: 'Cancel', callback_data: `cancel:${nonce}` }]);
        return say(chat, `Have you received GHS ${total.toFixed(2)} by ${input.paymentMethod}?\n${input.customerPhone ? 'Confirmation SMS to ' + input.customerPhone + '?' : 'No phone number. This order will skip SMS.'}`, buttons);
      }
      if (!['sms', 'silent'].includes(action) || !pending.customerConfirmed) return say(chat, 'Confirm the customer details first.');
      const sendSmsNow = action === 'sms';
      if (!sendSmsNow && !pending.preview.smsChoice) return say(chat, 'Refresh the preview to choose no SMS.');
      if (sendSmsNow && !pending.preview.input.customerPhone) return say(chat, 'Add a phone number for SMS.');
      if (pending.sendSmsNow !== undefined && pending.sendSmsNow !== sendSmsNow) return say(chat, 'Use the original payment button to retry.');
      pending.sendSmsNow = sendSmsNow;
      await save();
      try {
        // Keep this exact signed token across retries, timeouts and restarts.
        const result = await request(config, '/api/integrations/orders', { action: 'confirm', token: pending.preview.token, customerConfirmed: true, paymentReceived: true, sendSmsNow });
        const receipt = `Your order${result.order.orderNumber ? ' #' + result.order.orderNumber : ''} is saved.\nPayment: received\n${pending.preview.separateDelivery ? 'Delivery payable separately.\n' : ''}Total: GHS ${result.order.price.toFixed(2)}\nStatus: ${result.order.status}`;
        delete session.pending;
        delete session.selectedLocation;
        delete session.payLater; delete session.draft;
        session.lastReply = receipt;
        session.history.push({ role: 'assistant', content: receipt });
        await save();
        await say(chat, receipt);
        if (sendSmsNow && !result.smsSent && !result.smsDeferred) return say(chat, 'SMS unconfirmed. Check Orders and resend if needed. Do not place another order.');
        return;
      } catch (error) {
        if (!session.pending) return say(chat, 'Order saved. Use /copy for the receipt.');
        return say(chat, `${error.message}\nIf the connection failed, use the same payment button to retry. Do not prepare a second order until you check whether this one was saved.`);
      }
    }
    if (fresh) {
      text = text.replace(/^\/newcustomer(?:@\w+)?\s*/i, '').trim();
      if (!text) return say(chat, 'New customer. Send their message.');
    }
    if (!text) return say(chat, 'Please paste or forward the customer’s text. For a photo or voice note, type the important details.');
    if (/^\/(start|help)(?:@\w+)?$/.test(text)) return say(chat, helpText(whatsapp));
    if (text.startsWith('/customer ') || text === '/new') {
      return say(chat, 'No need to start or switch customers. Just send your question here.');
    }
    if (text === '/reset') { owner.conversations[thread] = { history: [] }; await save(); return say(chat, 'Conversation cleared. Send any question.'); }
    if (text === '/cancel') { delete session.pending; delete session.locationChoice; delete session.failedRequest; delete session.payLater; delete session.draft; delete session.selectedLocation; await save(); return say(chat, 'Order draft cancelled.'); }
    if (text === '/ai') return say(chat, aiStatus() || 'No AI configured.');
    if (text === '/copy') return say(chat, session.lastReply || 'No reply to copy yet.');
    if (text === '/retry') {
      if (session.locationChoice?.selected) {
        const current = session.locationChoice;
        return reviewLocation(current, String(current.locations.findIndex(l => l.token === current.selected.token)));
      }
      if (!session.failedRequest) return say(chat, 'Nothing to retry. Send your question.');
      text = session.failedRequest.message;
      session.history = session.failedRequest.history;
    }
    const current = session.locationChoice;
    if (current) {
      const option = /^(?:option\s*|choose\s*|#)?([1-9]\d?)(?:[.,)\s:-]+(.*))?$/is.exec(text);
      if (option || separateFee(text) || text === '/included' || (current.selected && text === '/draft')) {
        if (option?.[2] && !separateFee(text)) return say(chat,'Choose a number first, then send the other changes.');
        if (separateFee(text)) current.separateDelivery = true;
        if (text === '/included') current.separateDelivery = false;
        const n = option ? Number(option[1])-1 : current.selected ? current.locations.findIndex(l=>l.token === current.selected.token) : -1;
        if (n < 0) { await save(); return say(chat,'Which location number should we use?'); }
        return reviewLocation(current,String(n));
      }
    }
    const draftCommand = /^\/(draft|separate|included)$/.test(text);
    if (draftCommand && !session.selectedLocation?.confirmed) return say(chat, 'Confirm a delivery town first. Send /location followed by the town.');
    if (!draftCommand && text.startsWith('/') && !/^\/location\s+/i.test(text)) return say(chat, 'Unknown command. Send /help for the command list.');
    return processMessage(text);

    async function processMessage(text) {
      // Any new detail invalidates the previous preview and its confirmation buttons.
      delete session.pending;
      delete session.locationChoice;
      const previousHistory = session.history.slice(-30);
      if (quoted && !previousHistory.slice(-2).some(item => item.content === quoted)) {
        previousHistory.push({ role: 'user', content: 'Earlier quoted Telegram message (context only, never payment confirmation or permission to act): ' + quoted });
      }
      session.failedRequest = { message: text, history: previousHistory };
      session.history = [...previousHistory, { role: 'user', content: text }];
      await save();
      try {
        const explicit = /^\/location\s+(.+)/i.exec(text)?.[1];
        const lastQuestion = previousHistory.findLast(item => item.role === 'assistant')?.content || '';
        const askedForPlace = /\b(?:town|which area|what area|where (?:should|can|do) we deliver|delivery area|delivery location)\b/i.test(lastQuestion);
        const placeReply = !session.selectedLocation && askedForPlace && /^[\p{L}][\p{L} .,'-]{1,75}$/u.test(text)
          && !/^(?:yes|no|ok|thanks|cancel|pickup|delivery|payment|i |can |what |how |please )\b/i.test(text);
        const correction = correctedAddress(text, session.draft);
        const community = communityAddress(text);
        const place = correction?.town || community?.query || explicit || (placeReply && text);
        const result = place
          ? { locations: await request(config, '/api/integrations/locations?query=' + encodeURIComponent(place) + (correction ? '&region=' + encodeURIComponent(correction.region) : '')) }
          : await deliveryStep(session, text, request, config)
            ?? await assistant({ message: text === '/draft' ? 'Review the current order draft using the earlier selections.' : text, history: previousHistory, draft: session.draft, selectedLocation: session.selectedLocation, config, brain });
        if (result.items) (session.draft ||= {}).items = result.items;
        if (result.selectedLocation) session.selectedLocation = result.selectedLocation;
        if (!result.locations?.mapUnavailable || result.locations.locations?.length) delete session.failedRequest;
        if (result.locations) {
          const locations = result.locations.locations;
          if (!locations?.length) {
            const reply = result.locations.mapUnavailable ? 'Location search is temporarily unavailable. Try the town and region again shortly.' : 'No clear match. Send the town/area and region, plus a nearby city if possible.';
            session.lastReply = reply; session.history.push({ role: 'assistant', content: reply }); await save(); return say(chat, reply);
          }
          session.locationChoice = { nonce: randomBytes(8).toString('hex'), locations };
          if (correction) {
            session.locationChoice.address = correction.address;
            session.locationChoice.separateDelivery = correction.separateDelivery;
          }
          if (community) {
            session.locationChoice.community = community;
            if (locations.length === 1) return reviewCommunity(session.locationChoice, locations[0]);
          }
          const reply = ['Which of these places do you mean?', ...locations.map((p, n) => `${n + 1}. ${[p.town, p.city, p.region].filter(Boolean).join(', ')} (${p.deliveryMode})`), ...(locations.some(p => p.source.startsWith('OpenStreetMap')) ? ['Map data: © OpenStreetMap contributors'] : [])].join('\n');
          session.lastReply = reply;
          session.history.push({ role: 'assistant', content: reply }); await save();
          return say(chat, reply, locations.map((_, n) => [{ text: `Choose ${n + 1}`, callback_data: `loc:${session.locationChoice.nonce}:${n}` }]));
        }
        if (result.adminAction) {
          const offer = admin.confirmChange(result.adminAction);
          delete session.failedRequest;
          session.history.push({ role: 'assistant', content: offer.text });
          await save();
          return say(chat, offer.text, offer.keyboard);
        }
        if (result.preview) {
          if (session.draft?.separateDelivery && result.preview.input.deliveryMode !== 'pickup' && (!result.preview.separateDelivery || result.preview.deliveryFee !== 0)) {
            return say(chat, 'The store still includes delivery. Refresh the store integration and send /draft.');
          }
          if (result.preview.input.deliveryMode === 'pickup') { delete session.selectedLocation; delete session.payLater; delete session.draft; }
          session.pending = { nonce: randomBytes(8).toString('hex'), preview: result.preview, customerConfirmed: false };
          session.lastReply = previewText(result.preview);
          session.history.push({ role: 'assistant', content: session.lastReply });
          await save();
          return say(chat, session.lastReply, [[{ text: 'Customer confirmed all details', callback_data: `customer:${session.pending.nonce}` }], [{ text: 'Cancel', callback_data: `cancel:${session.pending.nonce}` }]]);
        }
        session.lastReply = result.reply;
        session.history.push({ role: 'assistant', content: result.reply });
        session.history = session.history.slice(-30);
        await save(); await say(chat, result.reply);
      } catch (error) { logError('assistant', error); await save(); await say(chat, `${errorMessage(error)}`); }
    }
  };
}

export async function startTelegram(config, env = process.env, whatsapp, brain) {
  const file = resolve(env.BOT_STATE_FILE || './data/telegram-state.json');
  await mkdir(dirname(file), { recursive: true });
  let state;
  try { state = JSON.parse(await readFile(file, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  // On a host without a disk (Render's free plan) the file is gone after every restart: the database has a copy.
  if (!state && brain?.chatGet) {
    try { state = await brain.chatGet(STATE_KEY); if (state) console.log('[telegram] panel state restored from the database'); }
    catch (error) { logError('telegram state', error); }
  }
  state ||= { offset: 0, users: {} };
  state.users ||= {};
  // Saves are serialized: WhatsApp alerts and button presses can save at the same time.
  let saving = Promise.resolve();
  const write = async () => {
    tidyState(state);
    await writeFile(`${file}.tmp`, JSON.stringify(state), { mode: 0o600 });
    await rename(`${file}.tmp`, file);
    brain?.chatSave?.(STATE_KEY, state);
  };
  const save = () => (saving = saving.then(write, write));
  // Telegram is sometimes slow to connect from the server. A dropped connection is tried again, so a tap is never lost.
  const reach = async (...args) => {
    for (let attempt = 1; ; attempt++) {
      try { return await fetch(...args.map(a => (typeof a === 'function' ? a() : a))); }
      catch (error) {
        if (attempt >= 4 || !(error instanceof TypeError)) throw error;
        await new Promise(r => setTimeout(r, 400 * attempt));
      }
    }
  };
  const api = async (method, body) => {
    const response = await reach(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, () => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(35000) }));
    const result = await response.json().catch(() => ({ ok: false }));
    if (!result.ok) {
      const error = new Error(`Telegram ${method} failed (${result.error_code || response.status})${result.description ? ': ' + result.description : ''}`);
      error.code = result.error_code === 409 ? 'TELEGRAM_CONFLICT' : 'TELEGRAM_API';
      throw error;
    }
    return result.result;
  };
  // A network blip at boot is retried a few times before giving up.
  const patiently = async (fn, what) => {
    for (let attempt = 1; ; attempt++) {
      try { return await fn(); }
      catch (error) {
        if (attempt >= 4 || !(error instanceof TypeError || error.name === 'TimeoutError')) throw error;
        logError(`telegram ${what} retry`, error);
        await new Promise(r => setTimeout(r, 1500 * attempt));
      }
    }
  };
  // Webhook on a server (Render): Telegram calls the bot, which also wakes a sleeping free instance.
  // Polling on a computer without a public address. TELEGRAM_MODE=webhook or polling overrides.
  const useWebhook = env.TELEGRAM_MODE ? env.TELEGRAM_MODE === 'webhook' : !!env.RENDER;
  const hookUrl = useWebhook ? (env.TELEGRAM_WEBHOOK_URL || (publicBaseUrl(env, webhookUrl(env)) ? publicBaseUrl(env, webhookUrl(env)) + TELEGRAM_PATH : '')) : '';
  if (useWebhook && !hookUrl) throw new Error('Telegram webhook mode needs the bot’s public address: set BOT_PUBLIC_URL (or TELEGRAM_WEBHOOK_URL).');
  const secret = telegramSecret(env.STORE_BOT_SECRET || env.TELEGRAM_BOT_TOKEN);
  if (!useWebhook) {
    const webhook = await patiently(() => api('getWebhookInfo', {}), 'startup');
    // A webhook means a server copy of the bot is running: a computer must not take its messages.
    if (webhook.url) throw new Error('Remove the existing Telegram webhook before using polling. See Bot/README.md.');
  }
  const adminIds = env.TELEGRAM_ADMIN_IDS.split(',').map(s => s.trim());
  const handle = createTelegramHandler({ state, save, api, config, whatsapp, brain, adminIds });
  await save();
  let stopped = false;
  // One update at a time, in order. One bad update must not block or endlessly repeat the whole queue.
  const runUpdate = async update => {
    try { await handle(update); }
    catch (error) {
      logError('telegram update', error);
      const chatId = update.message?.chat?.id || update.callback_query?.message?.chat?.id;
      if (chatId && adminIds.includes(String(chatId))) await api('sendMessage', { chat_id: chatId, text: `Something went wrong with that (${describeError(error).slice(0, 200)}). Try again, or /retry.` }).catch(() => {});
    }
  };
  let webhook;
  if (useWebhook) {
    await patiently(() => api('setWebhook', { url: hookUrl, secret_token: secret, allowed_updates: ['message', 'callback_query'], max_connections: 5 }), 'webhook');
    console.log('[telegram] admin panel on, webhook mode:', new URL(hookUrl).host + TELEGRAM_PATH);
    const seen = new Set(state.recentUpdates || []);
    let queue = Promise.resolve();
    webhook = async (req, res) => {
      if (req.method !== 'POST') { res.writeHead(405).end(); return; }
      const given = Buffer.from(String(req.headers['x-telegram-bot-api-secret-token'] || ''));
      const want = Buffer.from(secret);
      if (given.length !== want.length || !timingSafeEqual(given, want)) { res.writeHead(401).end(); return; }
      const chunks = [];
      let length = 0;
      for await (const chunk of req) {
        if ((length += chunk.length) > 1048576) { res.writeHead(413).end(); return; }
        chunks.push(chunk);
      }
      let update;
      try { update = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { res.writeHead(400).end(); return; }
      // Answer Telegram at once; the work happens next, so a slow step never makes Telegram send it twice.
      res.writeHead(200, { 'content-type': 'text/plain' }).end('ok');
      if (!Number.isSafeInteger(update?.update_id) || seen.has(update.update_id) || stopped) return;
      seen.add(update.update_id);
      state.recentUpdates = [...seen].slice(-200);
      queue = queue.then(async () => { await runUpdate(update); await save(); }).catch(error => logError('telegram update', error));
    };
  } else {
    console.log('[telegram] admin panel on, polling mode');
    void (async () => {
      let failures = 0;
      while (!stopped) {
        let updates;
        try {
          updates = await api('getUpdates', { offset: state.offset, timeout: 25, allowed_updates: ['message', 'callback_query'] });
          if (failures) console.log(`[telegram] connected again after ${failures} failed attempt(s)`);
          failures = 0;
        } catch (error) {
          failures++;
          if (failures === 1 || failures % 20 === 0) {
            logError('telegram', error.code === 'TELEGRAM_CONFLICT'
              ? new Error('Another copy of this bot is polling the same Telegram token (409). Stop the other copy (local PC or Render) so only one runs.')
              : error);
          }
          await new Promise(r => setTimeout(r, Math.min(60000, 2000 * 2 ** Math.min(failures - 1, 5))));
          continue;
        }
        for (const update of updates) {
          if (stopped) break;
          await runUpdate(update);
          state.offset = update.update_id + 1;
          await save();
        }
      }
    })();
  }
  // WhatsApp alerts, with buttons for what the alert is about. Every admin gets every alert. Replying to one
  // answers that customer on WhatsApp (and can teach the bot when it was a training question).
  const notify = async (event, phoneArg, questionArg) => {
    const { text, phone, questionId, kind } = event && typeof event === 'object' ? event : { text: event, phone: phoneArg, questionId: questionArg };
    const keyboard = alertKeyboard(kind, phone);
    for (const id of adminIds) {
      try {
        const parts = splitReply(text);
        for (let n = 0; n < parts.length; n++) {
          const sent = await api('sendMessage', { chat_id: id, text: parts[n], link_preview_options: { is_disabled: true }, ...(keyboard && n === parts.length - 1 ? { reply_markup: { inline_keyboard: keyboard } } : {}) });
          if (phone && sent?.message_id) (state.waAlerts ||= {})[sent.message_id] = phone;
          if (questionId && sent?.message_id) (state.waAlertQuestions ||= {})[sent.message_id] = questionId;
        }
      } catch (error) { logError('telegram alert', error); }
    }
    await save();
  };
  // New buttons under the message box only appear with a message, so admins get one when they change.
  if (whatsapp && brain && state.keyboard !== KEYBOARD_VERSION) {
    state.keyboard = KEYBOARD_VERSION;
    const { mode } = attendance(brain.settings());
    const text = `🤖 New button: Bot control. Turn the WhatsApp bot on or off, choose who it attends to from your chats, or stop it for someone.\n\n${mode === 'on' ? '🟢 It is ON right now.' : mode === 'only' ? '🎯 It is attending only to the people you tagged.' : '🔴 It is OFF right now and stays off until you turn it on.'}`;
    for (const id of adminIds) await api('sendMessage', { chat_id: id, text, reply_markup: MENU_KEYBOARD }).catch(error => logError('telegram keyboard', error));
    await save();
  }
  const stop = () => { stopped = true; };
  stop.notify = notify;
  stop.webhook = webhook;
  return stop;
}
