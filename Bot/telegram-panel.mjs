// The team's control panel in Telegram: buttons instead of commands. Every WhatsApp chat at a glance,
// any customer opened by sending their number, and one tap to hand a chat to the bot, reply, have the
// bot write a message, follow up, send payment details, or finish the order once the money is in.
// Bot control decides who the bot attends to: everyone, only the people tagged, or nobody (attend.mjs).
// Buttons carry short "p:" codes (Telegram allows 64 bytes); typed steps (a reply, an instruction)
// remember what they are for in the admin's Telegram state for a few minutes.
import { randomBytes } from 'node:crypto';
import { writeForCustomer, FOLLOW_UP } from './assistant.mjs';
import { paymentLines } from './brain.mjs';
import { describeError, logError } from './errors.mjs';
import { attendAgain, attendance, attendEveryone, attendNobody, attendOnly, briefOf, quietFor, setBrief, stopAttending, untag } from './attend.mjs';
import { customerId, handleOf, isUserId } from './customer-id.mjs';
import { attendRequest, matchCustomers } from './find-customer.mjs';
import { numbersIn } from './whatsapp.mjs';
import { staffInstruction } from './staff-orders.mjs';

const MIN = 60000;
const HOUR = 60 * MIN;
const MODE_MS = 15 * MIN;

const btn = (text, data) => ({ text, callback_data: data });
const clip = (text, n) => (String(text ?? '').length > n ? String(text).slice(0, n - 1).trimEnd() + '…' : String(text ?? ''));

/** The always-there keyboard under the message box. */
export const MENU_KEYBOARD = {
  keyboard: [[{ text: '💬 Chats' }, { text: '🛒 Orders & drafts' }], [{ text: '🤖 Bot control' }, { text: '🔎 Find a number' }, { text: '☰ Menu' }]],
  resize_keyboard: true, is_persistent: true,
};
const MENU_BUTTONS = { '💬 Chats': 'need', '🛒 Orders & drafts': 'orders', '🤖 Bot control': 'control', '🔎 Find a number': 'find', '☰ Menu': 'menu' };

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
export const prettyPhone = p => (isUserId(p) ? 'number hidden' : /^233\d{9}$/.test(p) ? `+233 ${p.slice(3, 5)} ${p.slice(5, 8)} ${p.slice(8)}` : '+' + p);
/** The customer an alert or chat card is about, from its text: "WhatsApp Ama · +233…" or "👤 Ama · +233 24 …". */
export function phoneInCard(text) {
  const m = /^(?:WhatsApp|👤) [^\n]*?\+(\d[\d ]{8,18}\d)\s*$/m.exec(String(text || ''));
  // Number hidden: the card names them by @username.
  return m ? m[1].replace(/\D/g, '') : /^(?:WhatsApp|👤) [^\n]*?(@[\w.]{3,35})\s*$/m.exec(String(text || ''))?.[1] || '';
}

const ago = at => {
  if (!at) return 'never';
  const m = Math.max(0, Math.round((Date.now() - at) / MIN));
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};
const left = ms => (ms >= HOUR ? `${Math.floor(ms / HOUR)} h` : `${Math.max(1, Math.round(ms / MIN))} min`);
const handle = c => (isUserId(c.phone) ? handleOf(c) : prettyPhone(c.phone));
const who = c => (c.name ? `${c.name} (${handle(c)})` : handle(c));

const STATE_ICON = { asking: '❓', off: '💤', waiting: '⏳', attention: '🙋', failed: '⚠️', hold: '⛔', bot: '🤖' };
const ORDER_ICON = { approve: '🛒', claimed: '💰', payment: '💳', review: '🧾', basket: '🧺' };
const icon = c => (c.state === 'waiting' || (c.state === 'off' && c.waiting) ? '⏳' : ['approve', 'claimed'].includes(c.order) ? ORDER_ICON[c.order]
  : c.state !== 'bot' ? STATE_ICON[c.state] : ORDER_ICON[c.order] || '🤖');
export const needsYou = c => ['waiting', 'asking', 'attention', 'failed'].includes(c.state) || c.waiting > 0 || ['approve', 'claimed'].includes(c.order);
const hasOrder = c => ['approve', 'payment', 'claimed', 'review'].includes(c.order);
const ORDER_LINE = {
  approve: '🛒 Order waiting for your go-ahead (then the bot sends the payment details)',
  payment: '💳 Order waiting for payment (payment details sent)',
  claimed: '💰 They say they have paid: check your MoMo or bank, then tap ✅ Payment received',
  review: '🧾 Order being confirmed with the customer',
  basket: '🧺 Basket in progress',
};
const LEGEND = '⏳ waiting for you · ❓ the bot asked you · 🙋 handed to you · 🛒 needs go-ahead · 💰 says paid · 💳 awaiting payment · 🧺 basket · ⛔ stopped · 💤 bot not attending · 🤖 bot handling';

/** Buttons under a WhatsApp alert, by what the alert is about. */
export function alertKeyboard(kind, phone) {
  if (!phone) return undefined;
  const open = btn('👀 Open chat', 'p:c:' + phone);
  if (['done', 'undone', 'failed', 'ai'].includes(kind)) return [[open]];
  if (kind === 'ask') return [[btn('✍️ Answer the bot', 'p:an:' + phone), open], [btn('💬 Reply to them myself', 'p:rp:' + phone)]];
  // Someone the bot is not attending to is buying, or it is urgent: hand them to the bot, or attend to them yourself.
  if (['buying', 'urgent'].includes(kind)) return [[btn('🎯 Let the bot attend', 'p:oa:' + phone)], [btn('✍️ I’ll attend', 'p:rp:' + phone), open]];
  const rows = [[open, btn('🤖 Bot, take over', 'p:t:' + phone)]];
  if (['payment', 'order_auto', 'order'].includes(kind)) rows.push([btn('✅ Payment received', 'p:pd:' + phone)]);
  if (kind === 'order') rows.push([btn('👍 Approve: send payment details', 'p:ok:' + phone)]);
  rows.push([btn('✍️ Reply', 'p:rp:' + phone), btn('🧠 Tell the bot what to say', 'p:i:' + phone)]);
  return rows;
}

const PICK_PAGE = 8;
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
    view = await view;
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
    let questions = 0;
    if (brain) { try { questions = (await brain.questions('open')).length; } catch { /* shown as 0 */ } }
    const keyboard = [];
    if (whatsapp && brain) keyboard.push([btn('🤖 Bot control: ' + modeShort(), 'p:bc')]);
    if (whatsapp) keyboard.push([btn(`💬 Need you (${need})`, 'p:l:need'), btn(`🛒 Orders & drafts (${orders})`, 'p:l:orders')],
      [btn('📋 All recent chats', 'p:l:all'), btn('🔎 Find a number', 'p:find')]);
    keyboard.push([btn('🌐 Website orders', 'p:wo'), btn('💰 Sales & stock', 'p:sa')]);
    if (brain) keyboard.push([btn(`❓ Bot questions (${questions})`, 'p:q'), btn('🎓 Teach the bot', 'p:teach')]);
    keyboard.push([btn('📊 Status', 'p:st'), btn('📖 All commands', 'p:help')]);
    return {
      text: [note, 'REDOX control panel',
        whatsapp ? `💬 ${need} chat${need === 1 ? '' : 's'} need${need === 1 ? 's' : ''} you · 🛒 ${orders} order${orders === 1 ? '' : 's'} in chats\n🤖 ${modeLine()}` : '',
        whatsapp ? 'Tap a button. To open any customer, just send their number, like 0241234567.' : 'Tap a button.'].filter(Boolean).join('\n\n'),
      keyboard,
    };
  }

  // ── Bot control: who the bot attends to ─────────────────────────────────────
  const attending = () => attendance(brain?.settings?.() || {});
  const nameOf = phone => { const c = whatsapp?.info?.(phone); return c ? who(c) : prettyPhone(phone); };
  const shortName = phone => { const c = whatsapp?.info?.(phone); return clip(c?.name || (c ? handle(c) : prettyPhone(phone)), 22); };
  const modeShort = () => { const a = attending(); return a.mode === 'on' ? '🟢 ON' : a.mode === 'only' ? `🎯 only ${a.only.length === 1 ? shortName(a.only[0]) : a.only.length + ' people'}` : '🔴 OFF'; };
  const modeLine = () => {
    const a = attending();
    return a.mode === 'on' ? `The bot is ON 🟢 and attends to everyone${a.stopped.length ? `, except ${a.stopped.length} you stopped` : ''}.`
      : a.mode === 'only' ? `The bot attends ONLY to ${a.only.slice(0, 5).map(nameOf).join(', ')}${a.only.length > 5 ? ` and ${a.only.length - 5} more` : ''} 🎯 Everyone else gets nothing from it.`
        : 'The bot is OFF 🔴 It sends nothing to anyone.';
  };
  function controlView(note = '') {
    if (!brain) return { text: 'The bot’s database is not reachable right now, so it can’t be switched here. WhatsApp answers stay off until it is back.', keyboard: [back()] };
    const a = attending();
    const keyboard = [];
    if (a.mode !== 'on') keyboard.push([btn('🟢 Turn ON for everyone', 'p:on')]);
    if (a.mode !== 'off') keyboard.push([btn('🔴 Pause completely', 'p:off')]);
    keyboard.push([btn('🎯 Choose who it attends to', 'p:only')], [btn('⛔ Stop attending to someone', 'p:stop')]);
    if (a.mode === 'only') for (const n of a.only.slice(0, 10)) keyboard.push([btn('👤 ' + shortName(n), 'p:c:' + n), btn('✖️ Remove tag', 'p:ou:' + n)]);
    for (const n of a.stopped.slice(-10)) keyboard.push([btn('⛔ ' + shortName(n), 'p:c:' + n), btn('✅ Attend again', 'p:ag:' + n)]);
    keyboard.push([btn('🔄 Refresh', 'p:bc'), ...back()]);
    return {
      text: [note, '🤖 Bot control', modeLine(),
        a.stopped.length ? '⛔ Never attending to: ' + a.stopped.slice(-10).map(nameOf).join(', ') + (a.stopped.length > 10 ? ` and ${a.stopped.length - 10} more` : '') : '',
        a.mode === 'on' ? '' : 'For everyone else, you get an alert only when it is urgent or they want to buy, and nobody on the team is answering them. Every chat is under 📋 All recent chats.'].filter(Boolean).join('\n\n'),
      keyboard,
    };
  }
  // People who wrote while the bot was away, or who hide their number, are fetched from WhatsApp first (a few seconds at most).
  const upToDate = async () => { if (whatsapp.sync) { let timer; await Promise.race([whatsapp.sync(), new Promise(r => { timer = setTimeout(r, 8000); })]); clearTimeout(timer); } };
  async function search(query) {
    let found = matchCustomers(whatsapp.chats(200), query);
    if (!found.people.length) { await upToDate(); found = matchCustomers(whatsapp.chats(200), query); }
    return found;
  }
  /**
   * The owner says who: "attend to @yaw_demo", "stop attending to Ama", or a bare name while the bot asks for one.
   * One clear match is done at once; several are offered as buttons; nobody is ever guessed.
   */
  async function attendTo(chat, { action, number = '', username = '', name = '', only = false, brief = '', again = '' }) {
    if (!brain && action !== 'open') return show(chat, undefined, controlView());
    let phone = number && phoneFrom(number);
    const query = username ? '@' + username : name;
    if (!phone) {
      if (!query) return action === 'stop' ? show(chat, undefined, controlView('Who should the bot stop attending to? Tap ⛔ below, or type “stop attending to” and their name.')) : show(chat, undefined, pickView(chat, 0, 'Tap the person below.'));
      const { people, mentions } = await search(query);
      if (people.length !== 1) {
        // Asked for a name by a button: another try can be typed straight away.
        if (again) await setMode(chat, { mode: again });
        const offer = (people.length ? people : mentions).slice(0, 8);
        const text = people.length ? `${people.length} people match “${query}”. Which one?`
          : mentions.length ? `Nobody on WhatsApp is called “${query}”, but it was mentioned in ${offer.length === 1 ? 'this chat' : 'these chats'}. Is it one of them?`
            : `I can’t find “${query}” in the WhatsApp chats of the last 7 days. WhatsApp only shows the bot the name they chose themselves, not the name saved on your phone. Send their number or @username, or pick them from the list.`;
        const code = { attend: only ? 'p:o1:' : attending().mode === 'on' ? 'p:o:' : 'p:oa:', stop: 'p:h:', open: 'p:c:' }[action];
        return show(chat, undefined, { text, keyboard: [...offer.map(c => [btn(`${clip(who(c), 44)} · ${ago(c.updated)}`, code + c.phone)]), [btn('📋 Choose from the list', 'p:only'), ...back()]] });
      }
      phone = people[0].phone;
    } else { if (!whatsapp.info(phone)) await upToDate(); phone = whatsapp.info(phone)?.phone || phone; }
    if (action === 'open') return show(chat, undefined, cardView(phone));
    if (action === 'stop') return stop(chat, undefined, phone);
    if (brief) await setBrief(brain, phone, brief);
    return tag(chat, undefined, phone, only ? 'only' : attending().mode === 'on' ? '' : 'add');
  }
  // The chats as a tick list: tap a name to give the bot access to that person, tap again to take it back.
  // A typed number does the same for someone who is not on the list.
  async function pickView(chat, page = 0, note = '') {
    if (!brain) return controlView();
    await setMode(chat, { mode: 'only' });
    await upToDate();
    const a = attending();
    const recent = whatsapp.chats(200);
    const seen = new Set(recent.map(c => c.phone));
    // People given access who have not written lately stay on the list, first, so they can always be unticked.
    const rows = [...a.only.filter(n => a.mode === 'only' && !seen.has(n)).map(phone => ({ phone })), ...recent.filter((c, i) => recent.findIndex(x => x.phone === c.phone) === i)];
    const pages = Math.max(1, Math.ceil(rows.length / PICK_PAGE));
    page = Math.min(Math.max(0, Math.trunc(Number(page)) || 0), pages - 1);
    const keyboard = rows.slice(page * PICK_PAGE, (page + 1) * PICK_PAGE).map(c => {
      const mark = a.stopped.includes(c.phone) ? '⛔' : a.mode === 'only' && a.only.includes(c.phone) ? '✅' : '⬜';
      return [btn(`${mark} ${clip(c.name || handle(c), 24)}${c.updated ? ' · ' + ago(c.updated) : ''}`, `p:pt:${c.phone}:${page}`), btn('👀 Open', 'p:c:' + c.phone)];
    });
    if (pages > 1) keyboard.push([...(page ? [btn('◀️ Newer', 'p:only:' + (page - 1))] : []), ...(page < pages - 1 ? [btn('Older ▶️', 'p:only:' + (page + 1))] : [])]);
    keyboard.push([btn('🔄 Refresh', 'p:only:' + page), ...back('p:bc', '⬅️ Bot control')]);
    return {
      text: [note, '🎯 Choose who the bot attends to', modeLine(),
        rows.length ? `Tap a name to give the bot access. Tap again to take it back.${a.stopped.length ? ' ⛔ means you stopped it for them.' : ''}` : 'No WhatsApp chats in the last 7 days.',
        'Or just type who: a name, @username or number, like “attend to @yaw_demo” or “attend to 0241234567”.'].filter(Boolean).join('\n\n'),
      keyboard,
    };
  }
  async function pick(chat, messageId, phone, page) {
    if (!brain) return show(chat, messageId, controlView());
    const a = attending();
    const stopped = a.stopped.includes(phone);
    if (a.mode === 'on' && !stopped) return tag(chat, messageId, phone);
    if (a.mode === 'only' && a.only.includes(phone)) {
      await untag(brain, phone);
      return show(chat, messageId, pickView(chat, page, `⬜ The bot no longer attends to ${nameOf(phone)}.`));
    }
    await attendAgain(brain, phone);
    // Whatever they already asked and nobody answered gets its answer now.
    const r = whatsapp.takeOver(phone);
    return show(chat, messageId, pickView(chat, page, `✅ The bot attends to ${nameOf(phone)} now${r?.answering ? ' and is answering their last message' : ', starting with their next message'}. Tap 👀 Open to give it instructions for them.`));
  }
  /** Tag a person. Asks first when that changes what happens to everyone else. */
  async function tag(chat, messageId, phone, how = '') {
    const a = attending();
    if (!how && a.mode === 'on') {
      return show(chat, messageId, { text: `Attend ONLY to ${nameOf(phone)}?\n\nThe bot stops answering everyone else until you turn it on again.`,
        keyboard: [[btn('🎯 Yes, only this person', 'p:o1:' + phone)], back('p:c:' + phone, '⬅️ No, keep attending to everyone')] });
    }
    if (!how && a.mode === 'only' && !a.only.includes(phone)) {
      return show(chat, messageId, { text: `The bot is attending to ${a.only.map(nameOf).join(', ')}.\n\nSwitch to ${nameOf(phone)}, or attend to them too?`,
        keyboard: [[btn('🎯 Only this person', 'p:o1:' + phone)], [btn('➕ Attend to them too', 'p:oa:' + phone)], back('p:bc', '⬅️ Back')] });
    }
    // Asked from an alert while the bot is on for everyone (it was turned on since): only a stop to lift.
    if (how === 'add') await attendAgain(brain, phone);
    else await attendOnly(brain, phone);
    return takeOver(chat, messageId, phone, attending().mode === 'on' ? '' : `🎯 ${modeLine()}`);
  }

  // The bot's question is answered: it tells the customer in its own words, at once, and carries on.
  async function answerBot(chat, messageId, phone, answer) {
    const c = whatsapp.info(phone);
    if (!c?.windowLeft) return show(chat, messageId, cardView(phone, c ? '⛔ Not sent: it is over 24 hours since they wrote, so WhatsApp does not let us message them first.' : ''));
    // "Payment received" as the answer finishes the order, the same as the button.
    const order = staffInstruction(answer);
    if (order && ['approve', 'payment', 'claimed'].includes(c.order)) {
      const paid = order.kind === 'paid' || (order.kind === 'confirm' && c.order !== 'approve');
      if (paid || c.order === 'approve') return orderResult(chat, messageId, phone, paid ? 'paid' : 'approve', paid ? { paymentMethod: order.paymentMethod, momoNetwork: order.momoNetwork } : undefined);
    }
    const id = await show(chat, messageId, { text: `🤖 Got it. Telling ${who(c)}…`, keyboard: [] });
    const instruction = `You asked the shop owner this about the customer: "${c.asking || 'what to tell them'}". The owner's answer: "${answer}". Now tell the customer, continuing the chat. Say what the answer says and nothing it doesn't.`;
    let text = '';
    try { text = await compose(c, instruction); } catch (error) { logError('telegram answer', error); }
    // A phone or account number nobody gave it never goes out by itself.
    const known = new Set([phone, ...numbersIn([answer, ...paymentLines(brain?.business?.() || {}), ...c.history.map(m => m.content)].join('\n'))].map(n => n.slice(-9)));
    if (!text || numbersIn(text).some(n => !known.has(n.slice(-9)))) return offerDraft(chat, id, c, answer, instruction, 'I couldn’t word it well right now. Send your answer as you typed it?');
    try { await whatsapp.sendTo(phone, text, { asBot: true }); }
    catch (error) { return show(chat, id, cardView(phone, `❌ Not sent: ${error.message}`)); }
    return show(chat, id, cardView(phone, `✅ The bot told them:\n“${text}”`));
  }

  function listView(kind, chat) {
    const all = whatsapp.chats();
    const rows = kind === 'need' ? all.filter(needsYou) : kind === 'orders' ? all.filter(c => c.order) : all.slice(0, 30);
    const title = { need: '💬 Chats that need you', orders: '🛒 Orders & drafts in WhatsApp chats', all: '📋 Recent WhatsApp chats' }[kind];
    const empty = { need: 'Nothing needs you right now ✅', orders: 'No orders or baskets in WhatsApp chats right now.', all: 'No WhatsApp chats in the last 7 days.' }[kind];
    const shown = rows.slice(0, 20);
    const lines = shown.map(c => `${icon(c)} ${who(c)} · ${ago(c.updated)}${c.waiting ? ` · ${c.waiting} unanswered` : ''}${kind === 'orders' && c.total ? ` · GHS ${c.total}` : ''}${c.note && c.state !== 'bot' ? '\n     ' + clip(c.note, 90) : ''}`);
    const keyboard = shown.map(c => [btn(`${icon(c)} ${clip(c.name || handle(c), 28)} · ${ago(c.updated)}`, 'p:c:' + c.phone)]);
    const preparing = owner(chat).conversations?.[owner(chat).activeThread];
    if (kind === 'orders' && preparing?.pending) keyboard.push([btn('📝 The order you are preparing here', 'p:mydraft')]);
    keyboard.push([btn('🔄 Refresh', 'p:l:' + kind), ...back()]);
    return {
      text: [title, rows.length ? lines.join('\n') : empty, rows.length > shown.length ? `…and ${rows.length - shown.length} more. Send a number to open any chat.` : '', rows.length ? LEGEND : ''].filter(Boolean).join('\n\n'),
      keyboard,
    };
  }

  const briefFor = async phone => { try { return brain?.customer ? briefOf(await brain.customer(phone)) : ''; } catch { return ''; } };
  // The bot's switch for one person: attend to them, or stop.
  function attendButtons(phone, why, tagged) {
    if (!brain) return [];
    if (why === 'stopped') return [btn('✅ Attend to them again', 'p:ag:' + phone)];
    if (why === 'off') return [btn('🎯 Attend to them', 'p:o:' + phone), btn('⛔ Never attend', 'p:h:' + phone)];
    return [...(tagged ? [] : [btn('🎯 Only this person', 'p:o:' + phone)]), btn('⛔ Stop attending', 'p:h:' + phone)];
  }
  async function cardView(phone, note = '') {
    const c = whatsapp?.info(phone);
    const brief = await briefFor(phone);
    const briefRow = brain?.customer ? [btn(brief ? '📌 Change instructions' : '📌 Give the bot instructions', 'p:in:' + phone)] : [];
    if (!c) {
      const why = quietFor(phone, brain?.settings?.() || {});
      return {
        text: [note, `👤 ${prettyPhone(phone)}`, `No WhatsApp chat with ${prettyPhone(phone)} in the last 7 days.`,
          why === 'stopped' ? '⛔ The bot does not attend to them.' : why === 'off' ? '💤 The bot is not attending to them.' : '🤖 The bot answers when they write.',
          brief ? '📌 Your instructions: ' + clip(brief, 500) : '',
          isUserId(phone) ? '' : 'If they have written already, WhatsApp may be hiding their number: type their name or @username instead.',
          'WhatsApp only lets the shop write to someone who messaged us in the last 24 hours. You can set the bot up for them now, and it starts when they write.'].filter(Boolean).join('\n\n'),
        keyboard: [attendButtons(phone, why, attending().only.includes(phone)), briefRow, [btn('🔎 Another number', 'p:find'), ...back()]].filter(row => row.length),
      };
    }
    const p = c.phone;
    const open = c.windowLeft > 0;
    const stateLine = {
      bot: '🤖 The bot is handling this chat.',
      waiting: `⏳ The bot stopped and is waiting for you${c.note ? ': ' + c.note : '.'}`,
      hold: '⛔ Stopped: the bot does not attend to them until you say so.',
      off: '💤 The bot is not attending to this chat.',
      asking: `❓ The bot is asking you: ${c.asking}\nTap ✍️ Answer the bot, and it tells them in its own words.`,
      attention: `🙋 Handed to the team${c.note ? ': ' + c.note : ''}. The bot keeps answering alongside you.`,
      failed: `⚠️ The last reply did not deliver${c.note ? ': ' + c.note : '.'}`,
    }[c.state];
    const order = c.order && [ORDER_LINE[c.order],
      c.order === 'basket' ? c.items.map(i => `${i.quantity} × ${i.productName || String(i.productSlug || '').replace(/[-_]+/g, ' ')} (${i.color}, ${i.size})`).join('\n') : c.orderSummary].filter(Boolean).join('\n');
    const recent = c.history.slice(-8).map(m => `${m.role === 'user' ? '👤 Customer' : m.staff ? '🙋 Team' : '🤖 Bot'}: ${clip(m.content, 280)}`);
    const quiet = c.state === 'hold' ? 'stopped' : c.state === 'off' ? 'off' : '';
    const keyboard = [];
    if (c.state === 'asking') keyboard.push([btn('✍️ Answer the bot', 'p:an:' + p)]);
    if (!quiet || !brain) keyboard.push([btn('🤖 Bot, take over', 'p:t:' + p), ...(brain || quiet ? [] : [btn('⛔ Stop attending', 'p:h:' + p)])]);
    keyboard.push(attendButtons(p, quiet, c.tagged), briefRow);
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
      text: [note, `👤 ${c.name ? c.name + ' · ' : ''}${handle(c)}`,
        [stateLine, c.tagged ? '🎯 Tagged: the bot attends to them and not to everyone.' : '', c.waiting ? `${c.waiting} message${c.waiting > 1 ? 's' : ''} from them not answered yet.` : ''].filter(Boolean).join('\n'),
        c.lastInboundAt ? (open ? `Last message from them ${ago(c.lastInboundAt)} · you can write to them for ${left(c.windowLeft)} more.`
          : `⛔ They last wrote ${ago(c.lastInboundAt)}. WhatsApp only lets us write after they message again.`) : '',
        brief ? '📌 Your instructions: ' + clip(brief, 600) : '',
        order, recent.length ? 'Recent:\n' + recent.join('\n') : 'No messages saved for this chat yet.',
        open ? 'Reply to this message to answer them on WhatsApp.' : ''].filter(Boolean).join('\n\n'),
      keyboard: keyboard.filter(row => row.length),
    };
  }

  const typed = text => (phoneFrom(text) ? { number: text } : /^@/.test(text) ? { username: text.slice(1) } : { name: text });
  const prompt = (text, cancel = 'p:x') => ({ text, keyboard: [[btn('✖️ Cancel', cancel)]] });

  // The bot writes a message for the customer from the admin's instruction; it goes only when they press Send.
  async function draftFor(chat, messageId, phone, instruction) {
    const c = whatsapp.info(phone);
    if (!c || !c.windowLeft) return show(chat, messageId, cardView(phone, c ? '⛔ It is over 24 hours since they wrote, so WhatsApp does not let us message them first.' : ''));
    const id = await show(chat, messageId, { text: `✍️ Writing a message for ${who(c)}…`, keyboard: [] });
    let text = '';
    let problem = '';
    try { text = await compose(c, instruction); } catch (error) { problem = describeError(error); }
    if (!text) return show(chat, id, cardView(phone, `❌ The bot could not write it right now${problem ? ` (${clip(problem, 120)})` : ''}. Try again, or reply yourself.`));
    return offerDraft(chat, id, c, text, instruction, 'Send it?');
  }
  // One message in the shop's voice, from the chat, the shop's facts and what the owner said about this customer.
  async function compose(c, instruction) {
    const facts = [paymentLines(brain?.business?.() || {}).join('\n'), ...(brain?.relevant ? brain.relevant(`${instruction} ${c.history.slice(-4).map(m => m.content).join(' ')}`) : [])].filter(Boolean).join('\n');
    return writer({ history: c.history, instruction, name: c.name, facts, style: brain?.settings?.().style || '', brief: await briefFor(c.phone) });
  }
  async function offerDraft(chat, id, c, text, instruction, ask) {
    const phone = c.phone;
    const o = owner(chat);
    const key = randomBytes(5).toString('hex');
    o.drafts = Object.fromEntries([...Object.entries(o.drafts || {}).slice(-9), [key, { phone, text, instruction, at: Date.now() }]]);
    await save();
    return show(chat, id, {
      text: `Message for ${who(c)}:\n\n${text}\n\n${ask}`,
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
  async function takeOver(chat, messageId, phone, first = '') {
    const r = whatsapp.takeOver(phone);
    if (!r) return show(chat, messageId, cardView(phone, first));
    // The bot is off or was stopped for them: having it take over means attending to this person.
    if (r.botOff) {
      if (!brain) return show(chat, messageId, controlView());
      if (quietFor(phone, brain.settings()) !== 'stopped') return tag(chat, messageId, phone);
      await attendAgain(brain, phone);
      return takeOver(chat, messageId, phone, '✅ The bot attends to them again.');
    }
    const note = (first ? first + '\n\n' : '') + (r.answering ? `🤖 On it: the bot is answering ${who(r)} now, and handles the chat from here.`
      : r.windowLeft ? `🤖 The bot handles ${who(r)}’s chat from here. Nothing is waiting for an answer: tap 👋 Follow up if you want it to message them.`
        : `🤖 The bot will answer ${who(r)}’s next message. It is over 24 hours since they wrote, so we can’t message them first.`);
    const id = await show(chat, messageId, cardView(phone, note));
    if (r.answering && whatsapp.settle) later(async () => {
      await whatsapp.settle(phone, 90000);
      const c = whatsapp.info(phone);
      const done = c?.state === 'asking' ? '❓ The bot needs something from you (below).' : c?.state === 'waiting' ? '⚠️ The bot still could not answer (the reason is below). Reply yourself, or tell it what to say.'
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

  async function stop(chat, messageId, phone) {
    if (brain) await stopAttending(brain, phone);
    whatsapp.pause(phone);
    const a = attending();
    return show(chat, messageId, cardView(phone, '⛔ The bot stopped attending to them, and stays out until you say so.' + (brain && a.mode === 'off' ? '\n🔴 It is not attending to anyone now.' : '')));
  }

  /** A button press. Returns { prep: phone } or { mydraft: true } for the order tools in telegram.mjs. */
  async function callback(chat, cb) {
    const [, action, arg = '', extra = ''] = String(cb.data || '').split(':');
    const at = cb.message?.message_id;
    const needWhatsapp = ['l', 'c', 't', 'h', 'rp', 'i', 'fu', 's', 'rw', 'det', 'ok', 'pd', 'pm', 'dc', 'dcw', 'dcq', 'mem', 'find', 'bc', 'on', 'off', 'only', 'stop', 'o', 'pt', 'o1', 'oa', 'ou', 'ag', 'in', 'inx', 'go', 'an'].includes(action);
    if (needWhatsapp && !whatsapp) return show(chat, at, { text: 'WhatsApp is switched off on this bot (KAPSO_ENABLED is not true).', keyboard: [back()] });
    if (['m', 'x'].includes(action)) { await clearMode(chat); return show(chat, at, await menuView(action === 'x' ? 'Cancelled.' : '')); }
    switch (action) {
      case 'l': return show(chat, at, listView(['need', 'orders', 'all'].includes(arg) ? arg : 'need', chat));
      case 'c': await clearMode(chat); return show(chat, at, cardView(arg));
      case 'find': await setMode(chat, { mode: 'find' }); return show(chat, at, prompt('🔎 Send the customer’s name, @username or WhatsApp number, like 0241234567.'));
      case 't': return takeOver(chat, at, arg);
      case 'h': return stop(chat, at, arg);
      case 'bc': await clearMode(chat); return show(chat, at, controlView());
      case 'only': return show(chat, at, pickView(chat, arg));
      case 'pt': return pick(chat, at, arg, extra);
      case 'stop': await setMode(chat, { mode: 'stop' }); return show(chat, at, prompt('⛔ Who should the bot not attend to? Send their name, @username or WhatsApp number, like 0241234567.', 'p:bc'));
      case 'o': return tag(chat, at, arg);
      case 'o1': return tag(chat, at, arg, 'only');
      case 'oa': return tag(chat, at, arg, 'add');
      case 'ou': await untag(brain, arg); return show(chat, at, controlView(`✖️ ${nameOf(arg)} is no longer tagged.`));
      case 'ag': await attendAgain(brain, arg); return takeOver(chat, at, arg, `✅ The bot attends to them again.`);
      case 'in': {
        const brief = await briefFor(arg);
        await setMode(chat, { mode: 'brief', phone: arg });
        return show(chat, at, { text: [`📌 What should the bot know and do with ${nameOf(arg)}? For example: “He is a wholesale buyer. Give him GHS 45 each from 20 pieces, find out his colours and when he needs them. If he asks for less than 45, ask me.”`,
          brief ? 'Now: ' + clip(brief, 1200) : '', 'Type it here. The bot follows it with this person until you change it.'].filter(Boolean).join('\n\n'),
        keyboard: [...(brief ? [[btn('🗑 Clear the instructions', 'p:inx:' + arg)]] : []), [btn('✖️ Cancel', 'p:c:' + arg)]] });
      }
      case 'inx': await setBrief(brain, arg, ''); await clearMode(chat); return show(chat, at, cardView(arg, '🗑 Instructions cleared. The bot treats them like any customer.'));
      case 'go': return draftFor(chat, at, arg, 'Start on the owner’s instructions for this customer now: write the next message that moves them forward, following on from the chat.');
      case 'an': {
        const c = whatsapp.info(arg);
        if (!c?.asking) return show(chat, at, cardView(arg, 'That question is settled already.'));
        await setMode(chat, { mode: 'askans', phone: arg });
        return show(chat, at, prompt(`❓ About ${who(c)}: ${c.asking}\n\nType your answer. The bot tells them in its own words.`, 'p:c:' + arg));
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
      case 'on': await attendEveryone(brain); return show(chat, at, controlView('✅ Done.'));
      // Pausing is one tap: it is what you want in a hurry, and turning it on again is one tap too.
      case 'off': await attendNobody(brain); return show(chat, at, controlView('✅ Done.'));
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
    const menu = MENU_BUTTONS[text] || (/^\/(?:menu|control|chats|find)(?:@\w+)?$/i.test(text) ? { menu: 'menu', control: 'control', chats: 'need', find: 'find' }[text.slice(1).split('@')[0].toLowerCase()] : '');
    if (menu) {
      await clearMode(chat);
      if (menu === 'menu') await show(chat, undefined, await menuView());
      else if (menu === 'control' && whatsapp) await show(chat, undefined, controlView());
      else if (!whatsapp) await show(chat, undefined, { text: 'WhatsApp is switched off on this bot.', keyboard: [back()] });
      else if (menu === 'find') { await setMode(chat, { mode: 'find' }); await show(chat, undefined, prompt('🔎 Send the customer’s name, @username or WhatsApp number, like 0241234567.')); }
      else await show(chat, undefined, listView(menu, chat));
      return true;
    }
    if (text.startsWith('/')) return false;
    const step = owner(chat).panel;
    if (step && Date.now() - step.at < MODE_MS) {
      await clearMode(chat);
      switch (step.mode) {
        case 'find': {
          await attendTo(chat, { ...(attendRequest(text) || { action: 'open', ...typed(text) }), again: 'find' });
          return true;
        }
        case 'only': case 'stop': {
          // Typed under the tick list: the same as ticking them. A longer text is an ordinary question for the assistant.
          const asked = attendRequest(text);
          if (!asked && !phoneFrom(text) && !/^@/.test(text) && (text.split(/\s+/).length > 4 || /\?$/.test(text))) break;
          await attendTo(chat, { ...(asked || { action: step.mode === 'stop' ? 'stop' : 'attend', ...typed(text) }), again: step.mode });
          return true;
        }
        case 'brief': {
          await setBrief(brain, step.phone, text);
          const c = whatsapp?.info(step.phone);
          const why = quietFor(step.phone, brain.settings(), {});
          await show(chat, undefined, { text: `📌 Saved. The bot follows this with ${nameOf(step.phone)}:\n“${clip(text, 1200)}”${why ? '\n\n💤 It is not attending to them yet. Tap 🎯 to start.' : ''}`,
            keyboard: [...(why ? [[btn('🎯 Attend to them now', (why === 'stopped' ? 'p:ag:' : 'p:o:') + step.phone)]] : []),
              ...(c?.windowLeft ? [[btn('👋 Message them now', 'p:go:' + step.phone)]] : []), back('p:c:' + step.phone, '👀 Open chat')] });
          return true;
        }
        case 'askans': await answerBot(chat, undefined, step.phone, text); return true;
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
    if (whatsapp) {
      const asked = attendRequest(text) || (/^@[\w.]{3,35}$/.test(text) ? { action: 'open', username: text.slice(1) } : null);
      if (asked) { await attendTo(chat, asked); return true; }
    }
    if (whatsapp && !phoneWanted) {
      const phone = phoneFrom(text);
      if (phone) { await attendTo(chat, { action: 'open', number: text }); return true; }
    }
    return false;
  }

  return { callback, message, answerBot, controlView, show, menuView, cardView, clearMode, idle: async () => { while (tasks.size) await Promise.all([...tasks]); } };
}
