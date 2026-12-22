// The team's control panel in Telegram: buttons instead of commands. Every WhatsApp chat at a glance,
// any customer opened by sending their number, and one tap to hand a chat to the bot, reply, have the
// bot write a message, follow up, send payment details, or finish the order once the money is in.
// Buttons carry short "p:" codes (Telegram allows 64 bytes); typed steps (a reply, an instruction)
// remember what they are for in the admin's Telegram state for a few minutes.
import { randomBytes } from 'node:crypto';
import { writeForCustomer, FOLLOW_UP } from './assistant.mjs';
import { paymentLines } from './brain.mjs';
import { describeError, logError } from './errors.mjs';

const MIN = 60000;
const HOUR = 60 * MIN;
const MODE_MS = 15 * MIN;

const btn = (text, data) => ({ text, callback_data: data });
const clip = (text, n) => (String(text ?? '').length > n ? String(text).slice(0, n - 1).trimEnd() + '…' : String(text ?? ''));

/** The always-there keyboard under the message box. */
export const MENU_KEYBOARD = {
  keyboard: [[{ text: '💬 Chats' }, { text: '🛒 Orders & drafts' }], [{ text: '🔎 Find a number' }, { text: '☰ Menu' }]],
  resize_keyboard: true, is_persistent: true,
};
const MENU_BUTTONS = { '💬 Chats': 'need', '🛒 Orders & drafts': 'orders', '🔎 Find a number': 'find', '☰ Menu': 'menu' };

/** A WhatsApp number the admin typed (0241234567, 241234567, +233 24 123 4567, 00233…), with country code. */
export function phoneFrom(text) {
  const raw = String(text || '').trim();
  if (!/^\+?[\d\s().-]{9,22}$/.test(raw)) return '';
  let d = raw.replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (/^0\d{9}$/.test(d)) d = '233' + d.slice(1);
  else if (/^[25]\d{8}$/.test(d)) d = '233' + d;
  return /^\d{10,15}$/.test(d) ? d : '';
}
export const prettyPhone = p => (/^233\d{9}$/.test(p) ? `+233 ${p.slice(3, 5)} ${p.slice(5, 8)} ${p.slice(8)}` : '+' + p);
/** The customer an alert or chat card is about, from its text: "WhatsApp Ama · +233…" or "👤 Ama · +233 24 …". */
export function phoneInCard(text) {
  const m = /^(?:WhatsApp|👤) [^\n]*?\+(\d[\d ]{8,18}\d)\s*$/m.exec(String(text || ''));
  return m ? m[1].replace(/\D/g, '') : '';
}

const ago = at => {
  if (!at) return 'never';
  const m = Math.max(0, Math.round((Date.now() - at) / MIN));
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};
const left = ms => (ms >= HOUR ? `${Math.floor(ms / HOUR)} h` : `${Math.max(1, Math.round(ms / MIN))} min`);
const who = c => (c.name ? `${c.name} (${prettyPhone(c.phone)})` : prettyPhone(c.phone));

const STATE_ICON = { waiting: '⏳', attention: '🙋', failed: '⚠️', hold: '⏸', bot: '🤖' };
const ORDER_ICON = { approve: '🛒', claimed: '💰', payment: '💳', review: '🧾', basket: '🧺' };
const icon = c => (c.state === 'waiting' ? '⏳' : ['approve', 'claimed'].includes(c.order) ? ORDER_ICON[c.order]
  : c.state !== 'bot' ? STATE_ICON[c.state] : ORDER_ICON[c.order] || '🤖');
export const needsYou = c => ['waiting', 'attention', 'failed'].includes(c.state) || c.waiting > 0 || ['approve', 'claimed'].includes(c.order);
const hasOrder = c => ['approve', 'payment', 'claimed', 'review'].includes(c.order);
const ORDER_LINE = {
  approve: '🛒 Order waiting for your go-ahead (then the bot sends the payment details)',
  payment: '💳 Order waiting for payment (payment details sent)',
  claimed: '💰 They say they have paid: check your MoMo or bank, then tap ✅ Payment received',
  review: '🧾 Order being confirmed with the customer',
  basket: '🧺 Basket in progress',
};
const LEGEND = '⏳ waiting for you · 🙋 handed to you · 🛒 needs go-ahead · 💰 says paid · 💳 awaiting payment · 🧺 basket · ⏸ paused · 🤖 bot handling';

/** Buttons under a WhatsApp alert, by what the alert is about. */
export function alertKeyboard(kind, phone) {
  if (!phone) return undefined;
  const open = btn('👀 Open chat', 'p:c:' + phone);
  if (['done', 'undone', 'failed', 'ai'].includes(kind)) return [[open]];
  const rows = [[open, btn('🤖 Bot, take over', 'p:t:' + phone)]];
  if (['payment', 'order_auto', 'order'].includes(kind)) rows.push([btn('✅ Payment received', 'p:pd:' + phone)]);
  if (kind === 'order') rows.push([btn('👍 Approve: send payment details', 'p:ok:' + phone)]);
  rows.push([btn('✍️ Reply', 'p:rp:' + phone), btn('🧠 Tell the bot what to say', 'p:i:' + phone)]);
  return rows;
}

const PAY_OPTIONS = [['MTN', 'MTN MoMo'], ['Telecel', 'Telecel Cash'], ['AT', 'AT Money']];

export function createPanel({ api, state, save, whatsapp, brain, admin, writer = writeForCustomer, help = () => '' }) {
  const tasks = new Set();
  // Work that finishes after the button press (the bot answering), so other taps are never held up.
  const later = fn => {
    const task = Promise.resolve().then(fn).catch(error => logError('telegram panel', error)).finally(() => tasks.delete(task));
    tasks.add(task);
  };
  const owner = chat => (state.users[chat] ||= {});
  const setMode = async (chat, mode) => { owner(chat).panel = { ...mode, at: Date.now() }; await save(); };
  const clearMode = async chat => { if (owner(chat).panel) { delete owner(chat).panel; await save(); } };

  // Shows a view: edits the message the button was on, or sends a new one. A chat card is remembered,
  // so replying to it answers that customer.
  async function show(chat, messageId, view) {
    const body = { chat_id: chat, text: clip(view.text, 3900), link_preview_options: { is_disabled: true }, reply_markup: { inline_keyboard: view.keyboard || [] } };
    let id = messageId;
    if (id) {
      try { await api('editMessageText', { ...body, message_id: id }); }
      catch (error) { if (!/not modified/i.test(error.message)) id = undefined; }
    }
    if (!id) id = (await api('sendMessage', body))?.message_id;
    if (view.phone && id) { (state.waAlerts ||= {})[id] = view.phone; await save(); }
    return id;
  }
  const back = (data = 'p:m', label = '⬅️ Menu') => [btn(label, data)];

  async function menuView(note = '') {
    const all = whatsapp?.chats?.() || [];
    const need = all.filter(needsYou).length;
    const orders = all.filter(c => c.order).length;
    const on = brain ? brain.settings().whatsapp !== 'off' : true;
    let questions = 0;
    if (brain) { try { questions = (await brain.questions('open')).length; } catch { /* shown as 0 */ } }
    const keyboard = [];
    if (whatsapp) keyboard.push([btn(`💬 Need you (${need})`, 'p:l:need'), btn(`🛒 Orders & drafts (${orders})`, 'p:l:orders')],
      [btn('📋 All recent chats', 'p:l:all'), btn('🔎 Find a number', 'p:find')]);
    keyboard.push([btn('🌐 Website orders', 'p:wo'), btn('💰 Sales & stock', 'p:sa')]);
    if (brain) keyboard.push([btn(`❓ Bot questions (${questions})`, 'p:q'), btn('🎓 Teach the bot', 'p:teach')]);
    keyboard.push([btn('📊 Status', 'p:st'), ...(brain ? [on ? btn('⏸ Turn WhatsApp bot OFF', 'p:off') : btn('▶️ Turn WhatsApp bot ON', 'p:on')] : [])]);
    keyboard.push([btn('📖 All commands', 'p:help')]);
    return {
      text: [note, 'REDOX control panel',
        whatsapp ? `💬 ${need} chat${need === 1 ? '' : 's'} need${need === 1 ? 's' : ''} you · 🛒 ${orders} order${orders === 1 ? '' : 's'} in chats · WhatsApp bot ${on ? 'ON 🤖' : 'OFF ⏸'}` : '',
        whatsapp ? 'Tap a button. To open any customer, just send their number, like 0241234567.' : 'Tap a button.'].filter(Boolean).join('\n\n'),
      keyboard,
    };
  }

  function listView(kind, chat) {
    const all = whatsapp.chats();
    const rows = kind === 'need' ? all.filter(needsYou) : kind === 'orders' ? all.filter(c => c.order) : all.slice(0, 30);
    const title = { need: '💬 Chats that need you', orders: '🛒 Orders & drafts in WhatsApp chats', all: '📋 Recent WhatsApp chats' }[kind];
    const empty = { need: 'Nothing needs you right now ✅ The bot is handling every chat.', orders: 'No orders or baskets in WhatsApp chats right now.', all: 'No WhatsApp chats in the last 7 days.' }[kind];
    const shown = rows.slice(0, 20);
    const lines = shown.map(c => `${icon(c)} ${who(c)} · ${ago(c.updated)}${c.waiting ? ` · ${c.waiting} unanswered` : ''}${kind === 'orders' && c.total ? ` · GHS ${c.total}` : ''}${c.note && c.state !== 'bot' ? '\n     ' + clip(c.note, 90) : ''}`);
    const keyboard = shown.map(c => [btn(`${icon(c)} ${clip(c.name || prettyPhone(c.phone), 28)} · ${ago(c.updated)}`, 'p:c:' + c.phone)]);
    const preparing = owner(chat).conversations?.[owner(chat).activeThread];
    if (kind === 'orders' && preparing?.pending) keyboard.push([btn('📝 The order you are preparing here', 'p:mydraft')]);
    keyboard.push([btn('🔄 Refresh', 'p:l:' + kind), ...back()]);
    return {
      text: [title, rows.length ? lines.join('\n') : empty, rows.length > shown.length ? `…and ${rows.length - shown.length} more. Send a number to open any chat.` : '', rows.length ? LEGEND : ''].filter(Boolean).join('\n\n'),
      keyboard,
    };
  }

  function cardView(phone, note = '') {
    const c = whatsapp?.info(phone);
    if (!c) {
      return {
        text: [note, `No WhatsApp chat with ${prettyPhone(phone)} in the last 7 days.`,
          'WhatsApp only lets the shop write to someone who messaged us in the last 24 hours. Ask them to send a message to the shop’s WhatsApp, then open them here.'].filter(Boolean).join('\n\n'),
        keyboard: [[btn('🔎 Another number', 'p:find'), ...back()]],
      };
    }
    const p = c.phone;
    const open = c.windowLeft > 0;
    const stateLine = {
      bot: '🤖 The bot is handling this chat.',
      waiting: `⏳ The bot stopped and is waiting for you${c.note ? ': ' + c.note : '.'}`,
      hold: '⏸ Paused: the bot stays quiet here until you tap 🤖 Bot, take over.',
      attention: `🙋 Handed to the team${c.note ? ': ' + c.note : ''}. The bot keeps answering alongside you.`,
      failed: `⚠️ The last reply did not deliver${c.note ? ': ' + c.note : '.'}`,
    }[c.state];
    const order = c.order && [ORDER_LINE[c.order],
      c.order === 'basket' ? c.items.map(i => `${i.quantity} × ${i.productName || String(i.productSlug || '').replace(/[-_]+/g, ' ')} (${i.color}, ${i.size})`).join('\n') : c.orderSummary].filter(Boolean).join('\n');
    const recent = c.history.slice(-8).map(m => `${m.role === 'user' ? '👤 Customer' : m.staff ? '🙋 Team' : '🤖 Bot'}: ${clip(m.content, 280)}`);
    const keyboard = [[btn('🤖 Bot, take over', 'p:t:' + p), ...(c.state === 'hold' ? [] : [btn('⏸ Pause bot', 'p:h:' + p)])]];
    if (hasOrder(c)) {
      if (c.order === 'approve') keyboard.push([btn('👍 Approve: send payment details', 'p:ok:' + p)]);
      keyboard.push([btn('✅ Payment received', 'p:pd:' + p), btn('❌ Cancel order', 'p:dc:' + p)]);
    }
    if (open) {
      keyboard.push([btn('✍️ Reply myself', 'p:rp:' + p), btn('🧠 Tell the bot what to say', 'p:i:' + p)]);
      keyboard.push([btn('👋 Follow up', 'p:fu:' + p), ...(c.order === 'approve' ? [] : [btn('💳 Send payment details', 'p:det:' + p)])]);
    }
    keyboard.push([btn('🧠 What the bot knows', 'p:mem:' + p), btn('📝 Prepare an order', 'p:prep:' + p)]);
    keyboard.push([btn('🔄 Refresh', 'p:c:' + p), btn('⬅️ Chats', 'p:l:need')]);
    return {
      phone: p,
      text: [note, `👤 ${c.name ? c.name + ' · ' : ''}${prettyPhone(p)}`,
        [stateLine, c.waiting ? `${c.waiting} message${c.waiting > 1 ? 's' : ''} from them not answered yet.` : ''].filter(Boolean).join('\n'),
        c.lastInboundAt ? (open ? `Last message from them ${ago(c.lastInboundAt)} · you can write to them for ${left(c.windowLeft)} more.`
          : `⛔ They last wrote ${ago(c.lastInboundAt)}. WhatsApp only lets us write after they message again.`) : '',
        order, recent.length ? 'Recent:\n' + recent.join('\n') : 'No messages saved for this chat yet.',
        open ? 'Reply to this message to answer them on WhatsApp.' : ''].filter(Boolean).join('\n\n'),
      keyboard,
    };
  }

  const prompt = (text, cancel = 'p:x') => ({ text, keyboard: [[btn('✖️ Cancel', cancel)]] });

  // The bot writes a message for the customer from the admin's instruction; it goes only when they press Send.
  async function draftFor(chat, messageId, phone, instruction) {
    const c = whatsapp.info(phone);
    if (!c || !c.windowLeft) return show(chat, messageId, cardView(phone, c ? '⛔ It is over 24 hours since they wrote, so WhatsApp does not let us message them first.' : ''));
    const id = await show(chat, messageId, { text: `✍️ Writing a message for ${who(c)}…`, keyboard: [] });
    let text = '';
    let problem = '';
    try {
      const business = brain?.business?.() || {};
      const facts = [paymentLines(business).join('\n'), ...(brain?.relevant ? brain.relevant(`${instruction} ${c.history.slice(-4).map(m => m.content).join(' ')}`) : [])].filter(Boolean).join('\n');
      text = await writer({ history: c.history, instruction, name: c.name, facts });
    } catch (error) { problem = describeError(error); }
    if (!text) return show(chat, id, cardView(phone, `❌ The bot could not write it right now${problem ? ` (${clip(problem, 120)})` : ''}. Try again, or reply yourself.`));
    const o = owner(chat);
    const key = randomBytes(5).toString('hex');
    o.drafts = Object.fromEntries([...Object.entries(o.drafts || {}).slice(-9), [key, { phone, text, instruction, at: Date.now() }]]);
    await save();
    return show(chat, id, {
      text: `Message for ${who(c)}:\n\n${text}\n\nSend it?`,
      keyboard: [[btn('✅ Send it', 'p:s:' + key), btn('🔁 Write it again', 'p:rw:' + key)],
        [btn('✍️ I’ll write it myself', 'p:rp:' + phone), btn('✖️ Cancel', 'p:c:' + phone)],
        ...(text.length <= 256 ? [[{ text: '📋 Copy', copy_text: { text } }]] : [])],
    });
  }

  async function sendAsShop(chat, phone, text) {
    try {
      await whatsapp.sendTo(phone, text);
      return show(chat, undefined, cardView(phone, '✅ Sent on WhatsApp.'));
    } catch (error) { return show(chat, undefined, cardView(phone, `❌ Not sent: ${error.message}`)); }
  }

  async function orderResult(chat, messageId, phone, action, options) {
    const r = await whatsapp.orderAction(phone, action, options);
    return show(chat, messageId, cardView(phone, `${r.ok ? '✅' : '❌'} ${r.text}`));
  }

  // "Bot, take over": the bot answers what is waiting now and handles the chat from here.
  async function takeOver(chat, messageId, phone) {
    const r = whatsapp.takeOver(phone);
    if (!r) return show(chat, messageId, cardView(phone));
    if (r.botOff) return show(chat, messageId, { text: '⏸ The WhatsApp bot is OFF for every customer right now, so it can’t take this chat. Turn it on first.', keyboard: [[btn('▶️ Turn the bot ON', 'p:on')], back('p:c:' + phone, '⬅️ Back')] });
    const note = r.answering ? `🤖 On it: the bot is answering ${who(r)} now, and handles the chat from here.`
      : r.windowLeft ? `🤖 The bot handles ${who(r)}’s chat from here. Nothing is waiting for an answer: tap 👋 Follow up if you want it to message them.`
        : `🤖 The bot will answer ${who(r)}’s next message. It is over 24 hours since they wrote, so we can’t message them first.`;
    const id = await show(chat, messageId, cardView(phone, note));
    if (r.answering && whatsapp.settle) later(async () => {
      await whatsapp.settle(phone, 90000);
      const c = whatsapp.info(phone);
      const done = c?.state === 'waiting' ? '⚠️ The bot still could not answer (the reason is below). Reply yourself, or tell it what to say.'
        : c?.history.at(-1)?.bot ? '✅ The bot answered. Its reply is the last message below.' : '🤖 The bot is handling this chat.';
      await show(chat, id, cardView(phone, done));
    });
  }

  async function websiteView(command, menu, note = '') {
    const done = command ? await admin.handle(command) : null;
    return { text: [note, done?.text || 'Which ones?'].filter(Boolean).join('\n\n'), keyboard: [...menu, back()] };
  }
  const ORDERS_MENU = [[btn('Today', 'p:wo:today'), btn('This week', 'p:wo:week'), btn('30 days', 'p:wo:month')],
    [btn('⏳ Pending', 'p:wo:pending'), btn('💳 Unpaid', 'p:wo:unpaid'), btn('🚚 Shipped', 'p:wo:shipped')]];
  const SALES_MENU = [[btn('Today', 'p:sa:today'), btn('This week', 'p:sa:week'), btn('30 days', 'p:sa:month')], [btn('📉 Low stock', 'p:ls')]];

  async function questionsView(note = '') {
    const list = await brain.questions('open');
    return {
      text: [note, list.length ? '❓ Questions the bot could not answer. Answer one and the bot learns it, and replies to customers still waiting.' : 'No open questions. The bot has everything it needs for now ✅',
        ...list.slice(0, 8).map(q => `#${q.id} (asked ${q.asked}×, ${ago(q.updated)}): ${clip(q.question, 160)}`)].filter(Boolean).join('\n\n'),
      keyboard: [...list.slice(0, 8).map(q => [btn(`✍️ Answer #${q.id}`, 'p:qa:' + q.id), btn(`🗑 Skip #${q.id}`, 'p:qs:' + q.id)]), back()],
    };
  }

  /** A button press. Returns { prep: phone } or { mydraft: true } for the order tools in telegram.mjs. */
  async function callback(chat, cb) {
    const [, action, arg = '', extra = ''] = String(cb.data || '').split(':');
    const at = cb.message?.message_id;
    const needWhatsapp = ['l', 'c', 't', 'h', 'rp', 'i', 'fu', 's', 'rw', 'det', 'ok', 'pd', 'pm', 'dc', 'dcw', 'dcq', 'mem', 'find'].includes(action);
    if (needWhatsapp && !whatsapp) return show(chat, at, { text: 'WhatsApp is switched off on this bot (KAPSO_ENABLED is not true).', keyboard: [back()] });
    if (['m', 'x'].includes(action)) { await clearMode(chat); return show(chat, at, await menuView(action === 'x' ? 'Cancelled.' : '')); }
    switch (action) {
      case 'l': return show(chat, at, listView(['need', 'orders', 'all'].includes(arg) ? arg : 'need', chat));
      case 'c': await clearMode(chat); return show(chat, at, cardView(arg));
      case 'find': await setMode(chat, { mode: 'find' }); return show(chat, at, prompt('🔎 Send the customer’s WhatsApp number, like 0241234567 or +233241234567.'));
      case 't': return takeOver(chat, at, arg);
      case 'h': {
        const ok = whatsapp.pause(arg);
        return show(chat, at, cardView(arg, ok ? '⏸ Paused. The bot stays quiet in this chat until you tap 🤖 Bot, take over.' : ''));
      }
      case 'rp': {
        const c = whatsapp.info(arg);
        if (!c?.windowLeft) return show(chat, at, cardView(arg, c ? '⛔ It is over 24 hours since they wrote, so WhatsApp does not let us message them first.' : ''));
        await setMode(chat, { mode: 'reply', phone: arg });
        return show(chat, at, prompt(`✍️ Type your message for ${who(c)}. It goes to them on WhatsApp as the shop.`, 'p:c:' + arg));
      }
      case 'i': {
        const c = whatsapp.info(arg);
        if (!c?.windowLeft) return show(chat, at, cardView(arg, c ? '⛔ It is over 24 hours since they wrote, so WhatsApp does not let us message them first.' : ''));
        await setMode(chat, { mode: 'instruct', phone: arg });
        return show(chat, at, prompt(`🧠 What should the bot tell ${who(c)}? For example: “tell her the black hoodie is back in L” or “ask for his delivery location”. You’ll see the message before it goes.`, 'p:c:' + arg));
      }
      case 'fu': return draftFor(chat, at, arg, FOLLOW_UP);
      case 's': case 'rw': {
        const draft = owner(chat).drafts?.[arg];
        if (!draft) return show(chat, at, { text: 'This message has expired. Open the chat and try again.', keyboard: [back()] });
        if (action === 'rw') return draftFor(chat, at, draft.phone, draft.instruction);
        delete owner(chat).drafts[arg];
        await save();
        try { await whatsapp.sendTo(draft.phone, draft.text); return show(chat, at, cardView(draft.phone, '✅ Sent on WhatsApp.')); }
        catch (error) { return show(chat, at, cardView(draft.phone, `❌ Not sent: ${error.message}`)); }
      }
      case 'det': return orderResult(chat, at, arg, 'details');
      case 'ok': return orderResult(chat, at, arg, 'approve');
      case 'pd': {
        const c = whatsapp.info(arg);
        if (!c || !hasOrder(c)) return show(chat, at, cardView(arg, '❌ There is no WhatsApp order the bot put together in this chat. Create it in the admin panel (Orders → New order).'));
        return show(chat, at, {
          text: `✅ Payment received from ${who(c)}?${c.total ? ` (GHS ${c.total})` : ''}\nHow did it come in? The order is created as paid and they get their order number on WhatsApp.`,
          keyboard: [PAY_OPTIONS.map(([net, label]) => btn(label, `p:pm:${c.phone}:${net}`)),
            [btn('🏦 Bank transfer', `p:pm:${c.phone}:BANK`), btn('💵 Cash', `p:pm:${c.phone}:CASH`)], back('p:c:' + c.phone, '⬅️ Back')],
        });
      }
      case 'pm': {
        const by = ['BANK', 'CASH'].includes(extra) ? { paymentMethod: extra } : { paymentMethod: 'MOMO', momoNetwork: PAY_OPTIONS.find(([n]) => n === extra)?.[0] || 'MTN' };
        const id = await show(chat, at, { text: '⏳ Creating the order…', keyboard: [] });
        return orderResult(chat, id, arg, 'paid', by);
      }
      case 'dc': {
        const c = whatsapp.info(arg);
        return show(chat, at, { text: `Cancel ${c ? who(c) : prettyPhone(arg)}’s order?`, keyboard: [[btn('✍️ Cancel and write to them', 'p:dcw:' + arg)], [btn('🗑 Cancel without a message', 'p:dcq:' + arg)], back('p:c:' + arg, '⬅️ Keep the order')] });
      }
      case 'dcw': await setMode(chat, { mode: 'decline', phone: arg }); return show(chat, at, prompt('✍️ Type the message for the customer. It goes to them, then the order is cancelled.', 'p:c:' + arg));
      case 'dcq': return orderResult(chat, at, arg, 'decline');
      case 'mem': {
        const done = await admin.handle('/customer ' + arg);
        return show(chat, at, { text: done?.text || 'Nothing saved about this customer yet.', keyboard: [back('p:c:' + arg, '⬅️ Back')] });
      }
      case 'prep': return { prep: arg };
      case 'mydraft': return { mydraft: true };
      case 'wo': return show(chat, at, await websiteView(arg ? '/orders ' + arg : '', ORDERS_MENU));
      case 'sa': return show(chat, at, await websiteView(arg ? '/sales ' + arg : '', SALES_MENU));
      case 'ls': return show(chat, at, await websiteView('/lowstock', SALES_MENU));
      case 'q': return show(chat, at, await questionsView());
      case 'qa': {
        const q = await brain.question(arg);
        if (!q) return show(chat, at, await questionsView('That question is gone.'));
        await setMode(chat, { mode: 'answer', id: q.id });
        return show(chat, at, prompt(`✍️ Type your answer to: “${clip(q.question, 300)}”\nThe bot learns it and replies to customers still waiting.`, 'p:q'));
      }
      case 'qs': { const done = await admin.handle('/skip ' + arg); return show(chat, at, await questionsView(done?.text)); }
      case 'teach': await setMode(chat, { mode: 'teach' }); return show(chat, at, prompt('🎓 Send what the bot should know, like “Printing: we print logos on tees, minimum 10 pieces, ready in 3 to 5 days”. It is saved as a note the bot uses with customers.'));
      case 'st': { const done = await admin.handle('/bot'); return show(chat, at, { text: done?.text || 'No status.', keyboard: [[btn('🔄 Refresh', 'p:st'), ...back()]] }); }
      case 'on': { const done = await admin.handle('/bot on'); return show(chat, at, await menuView(done?.text)); }
      case 'off':
        if (arg !== 'yes') return show(chat, at, { text: 'Turn the WhatsApp bot OFF for every customer? They get the away message once, and every message comes to you here.', keyboard: [[btn('⏸ Yes, turn it off', 'p:off:yes')], back('p:m', '⬅️ No, keep it on')] });
        return show(chat, at, await menuView((await admin.handle('/bot off'))?.text));
      case 'help': return show(chat, at, { text: help(), keyboard: [back()] });
      default: return show(chat, at, await menuView());
    }
  }

  /**
   * A typed message: the menu keyboard, a step the admin started with a button (a reply, an instruction,
   * a number to find), or a bare WhatsApp number. Returns true when handled.
   */
  async function message(chat, msg, { phoneWanted = false } = {}) {
    const text = msg.text?.trim();
    if (!text) return false;
    const menu = MENU_BUTTONS[text] || (/^\/(?:menu|chats|find)(?:@\w+)?$/i.test(text) ? { menu: 'menu', chats: 'need', find: 'find' }[text.slice(1).split('@')[0].toLowerCase()] : '');
    if (menu) {
      await clearMode(chat);
      if (menu === 'menu') await show(chat, undefined, await menuView());
      else if (!whatsapp) await show(chat, undefined, { text: 'WhatsApp is switched off on this bot.', keyboard: [back()] });
      else if (menu === 'find') { await setMode(chat, { mode: 'find' }); await show(chat, undefined, prompt('🔎 Send the customer’s WhatsApp number, like 0241234567 or +233241234567.')); }
      else await show(chat, undefined, listView(menu, chat));
      return true;
    }
    if (text.startsWith('/')) return false;
    const step = owner(chat).panel;
    if (step && Date.now() - step.at < MODE_MS) {
      await clearMode(chat);
      switch (step.mode) {
        case 'find': {
          const phone = phoneFrom(text);
          if (!phone) { await setMode(chat, { mode: 'find' }); await show(chat, undefined, prompt('That doesn’t look like a WhatsApp number. Send it like 0241234567 or +233241234567.')); return true; }
          await show(chat, undefined, cardView(phone));
          return true;
        }
        case 'reply': await sendAsShop(chat, step.phone, text); return true;
        case 'instruct': await draftFor(chat, undefined, step.phone, text); return true;
        case 'decline': {
          const r = await whatsapp.orderAction(step.phone, 'decline', { text });
          await show(chat, undefined, cardView(step.phone, `${r.ok ? '✅' : '❌'} ${r.text}`));
          return true;
        }
        case 'answer': { const done = await admin.handle(`/answer ${step.id} ${text}`); await show(chat, undefined, await questionsView(done?.text)); return true; }
        case 'teach': { const done = await admin.handle('/teach ' + text); await show(chat, undefined, { text: done?.text || 'Saved.', keyboard: [[btn('🎓 Teach something else', 'p:teach'), ...back()]] }); return true; }
      }
    }
    if (whatsapp && !phoneWanted) {
      const phone = phoneFrom(text);
      if (phone) { await show(chat, undefined, cardView(phone)); return true; }
    }
    return false;
  }

  return { callback, message, show, menuView, cardView, clearMode, idle: async () => { while (tasks.size) await Promise.all([...tasks]); } };
}
