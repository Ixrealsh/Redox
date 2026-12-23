// Telegram commands that give the team full control of the bot: switch it on or
// off, teach it, answer its training questions, read customer memory, and run the
// website's order and stock tools. Website changes always need a Confirm press.
import { randomBytes } from 'node:crypto';
import { SETTINGS } from './brain.mjs';
import { attendance, attendEveryone, attendNobody } from './attend.mjs';
import { aiStatus } from './ai-provider.mjs';
import { adminChange, adminReport } from './assistant.mjs';

const DAY = 86400000;
const STATUS_WORDS = { pending: 'Pending', processing: 'Processing', shipped: 'Shipped', delivered: 'Delivered', cancelled: 'Cancelled', canceled: 'Cancelled', unpaid: 'Awaiting Payment', awaiting: 'Awaiting Payment', failed: 'Payment Failed' };
const RANGES = { today: 'today', week: 'week', month: 'last30', last30: 'last30', all: 'all' };
const clip = (text, n) => (String(text).length > n ? String(text).slice(0, n - 1).trimEnd() + '…' : String(text));
const ago = at => {
  if (!at) return 'never';
  const m = Math.max(0, Math.round((Date.now() - at) / 60000));
  return m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};

export const ADMIN_HELP = [
  'Bot control:',
  '/bot: status of everything',
  '/control: turn the bot on or off, choose who it attends to from your chats, or stop it for someone',
  '/bot off or /bot on: stop or start WhatsApp answers for everyone',
  '/settings and /set name value: handoff message, reminders, style, learning',
  '',
  'Teach the bot (offline business info):',
  '/teach topic: what it should know',
  '/knowledge: list notes (/knowledge word to search)',
  '/editnote number new text, /pin number, /forget number',
  '',
  'Training:',
  '/questions: questions the bot could not answer',
  '/answer number your answer: teaches the bot and replies to waiting customers',
  '/skip number: drop a question',
  '',
  'Customers:',
  '/customer number: what the bot remembers',
  '/note number text: add a note the bot will use',
  '/forgetcustomer number',
  '',
  'Website:',
  '/orders (or /orders pending, /orders today): recent orders',
  '/sales (today, week or month) and /lowstock',
  '/ship order number, /setstatus order number status',
  '/stock product colour size count',
].join('\n');

export function createAdminCommands({ brain, whatsapp, request, config, shelf }) {
  // Prepared website changes and offers to save an answer, waiting for a button press.
  const pending = new Map();
  const remember = value => {
    const nonce = randomBytes(6).toString('hex');
    pending.set(nonce, { ...value, at: Date.now() });
    for (const [k, v] of pending) if (Date.now() - v.at > DAY) pending.delete(k);
    return nonce;
  };

  function confirmChange(change) {
    const nonce = remember({ type: 'change', change });
    return { text: change.summary, keyboard: [[{ text: 'Confirm', callback_data: `adm:${nonce}` }, { text: 'Cancel', callback_data: `admx:${nonce}` }]] };
  }

  // Offer to save a reply to a training question as knowledge.
  function offerLearning(questionId, answer) {
    const nonce = remember({ type: 'learn', questionId, answer });
    return { text: `Save this as the answer to question #${questionId}, so the bot can answer it next time?`, keyboard: [[{ text: 'Yes, teach the bot', callback_data: `learn:${nonce}` }, { text: 'No', callback_data: `nolearn:${nonce}` }]] };
  }

  async function deliverAnswer(q, text) {
    if (!whatsapp) return 0;
    let sent = 0;
    for (const w of q.waiting || []) {
      if (Date.now() - (w.at || 0) > DAY) continue;
      try {
        await whatsapp.sendTo(w.phone, text, { pause: false });
        if (whatsapp.chat(w.phone)?.questionId === q.id) whatsapp.resume(w.phone);
        sent++;
      } catch { /* window closed or chat gone */ }
    }
    return sent;
  }

  async function status() {
    const lines = ['REDOX bot status'];
    if (brain) {
      const st = await brain.stats();
      const set = brain.settings();
      const a = attendance(set);
      lines.push(`WhatsApp answers: ${a.mode === 'on' ? 'ON for everyone' : a.mode === 'only' ? 'ONLY for ' + a.only.map(n => '+' + n).join(', ') : 'OFF (nothing is sent, messages come to you)'}${a.stopped.length ? `, never for ${a.stopped.length} stopped` : ''}`,
        `Memory and knowledge: ${st.store}`, `Knowledge notes: ${st.knowledge} (${st.pinned} pinned)`,
        `Open training questions: ${st.openQuestions}`, `Customers in the last 30 days: ${st.customers30d}`,
        `Reminders: ${Number(set.reminder) > 0 ? 'after ' + set.reminder + ' min' : 'off'} · Learning: ${set.learn}`);
    }
    if (whatsapp) {
      const st = whatsapp.status();
      const waiting = whatsapp.list().filter(c => c.session.paused && ['human', 'attention', 'order', 'unsupported'].includes(c.session.pauseReason));
      lines.push(`Last WhatsApp webhook: ${st.lastWebhook ? ago(st.lastWebhook.at) : 'never'}`, `Customers waiting for an admin: ${waiting.length}`,
        ...waiting.slice(0, 5).map(c => `  ${c.session.name || ''} +${c.phone}, ${c.session.staffReplied ? 'answered' : 'not answered yet'}`));
    }
    lines.push('AI:', aiStatus() || 'No AI configured.');
    return lines.join('\n');
  }

  async function websiteView(view, args) {
    const words = args.toLowerCase().split(/\s+/).filter(Boolean);
    const range = RANGES[words.find(w => RANGES[w])] || (view === 'summary' ? 'today' : 'week');
    const st = STATUS_WORDS[words.find(w => STATUS_WORDS[w])];
    const query = new URLSearchParams({ view, range, limit: '15', ...(st ? { status: st } : {}) });
    return adminReport(await request(config, '/api/integrations/admin?' + query));
  }

  // Returns { text, keyboard? } when the message is one of these commands.
  async function handle(text) {
    const m = /^\/([a-z]+)(?:@\w+)?(?:\s+([\s\S]*))?$/i.exec(text.trim());
    if (!m) return;
    const name = m[1].toLowerCase();
    const args = (m[2] || '').trim();
    const need = () => { if (!brain) throw new Error('Memory is not available. Check DATABASE_URL in the bot settings.'); };
    try {
      switch (name) {
        case 'bot': {
          if (/^(on|off)$/i.test(args)) {
            need();
            const off = args.toLowerCase() === 'off';
            await (off ? attendNobody : attendEveryone)(brain);
            return { text: off ? '🔴 The WhatsApp bot is OFF. It sends nothing to anyone. You get an alert here only when it is urgent or someone wants to buy and nobody is answering them. /bot on to start again.' : '🟢 The WhatsApp bot is ON and attending to everyone.' };
          }
          return { text: await status() };
        }
        case 'settings': {
          need();
          const set = brain.settings();
          return { text: ['Settings (change with /set name value):', ...Object.entries(SETTINGS).filter(([, v]) => !v.hidden).map(([k, v]) => `${k}: ${set[k] || '(empty)'}\n  ${v.help}`)].join('\n') };
        }
        case 'set': {
          need();
          const [, key, value = ''] = /^(\w+)\s*([\s\S]*)$/.exec(args) || [];
          if (!key) return { text: 'Use /set name value. Send /settings to see the names.' };
          if (SETTINGS[key.toLowerCase()]?.hidden) return { text: 'Use 🤖 Bot control for that (/control).' };
          if (key.toLowerCase() === 'whatsapp') return handle('/bot ' + value.trim());
          const saved = await brain.setSetting(key.toLowerCase(), value);
          return { text: `Saved. ${key.toLowerCase()}: ${saved || '(empty)'}` };
        }
        case 'teach': {
          need();
          if (!args) return { text: 'Write it after /teach, for example:\n/teach Printing: we print logos on tees and hoodies, minimum 10 pieces, ready in 3 to 5 days.' };
          const k = await brain.teach(args);
          return { text: `Learned (#${k.id}). The bot uses this from now on.\n${k.topic}: ${clip(k.content, 300)}` };
        }
        case 'knowledge': {
          need();
          let notes = brain.knowledge();
          if (args) notes = notes.filter(k => (k.topic + ' ' + k.content).toLowerCase().includes(args.toLowerCase()));
          if (!notes.length) return { text: args ? 'No notes match that.' : 'Nothing taught yet. Use /teach to add what the bot should know about the business.' };
          return { text: [`${notes.length} note${notes.length > 1 ? 's' : ''}:`, ...notes.slice(-40).map(k => `#${k.id}${k.pinned ? ' 📌' : ''}${k.source === 'training' ? ' 🎓' : ''} ${clip(k.topic, 50)}: ${clip(k.content, 110)}`), '📌 always used · 🎓 learned from a question'].join('\n') };
        }
        case 'editnote': {
          need();
          const [, id, content] = /^#?(\d+)\s+([\s\S]+)$/.exec(args) || [];
          if (!id) return { text: 'Use /editnote number new text.' };
          const k = await brain.editKnowledge(id, content);
          return { text: `Updated #${k.id}: ${clip(k.content, 300)}` };
        }
        case 'pin': {
          need();
          const k = await brain.pin(args.replace('#', ''));
          return { text: k.pinned ? `📌 #${k.id} is now used in every answer.` : `#${k.id} is only used when relevant.` };
        }
        case 'forget': {
          need();
          const k = await brain.forget(args.replace('#', ''));
          return { text: `Forgot #${k.id}: ${clip(k.topic, 80)}` };
        }
        case 'questions': {
          need();
          const list = await brain.questions('open');
          if (!list.length) return { text: 'No open questions. The bot has everything it needs for now.' };
          return { text: ['Questions the bot could not answer:', ...list.map(q => `#${q.id} (${q.asked}×, ${ago(q.updated)}): ${clip(q.question, 200)}`), 'Answer with /answer number your answer. It teaches the bot and replies to customers still waiting. /skip number drops one.'].join('\n') };
        }
        case 'answer': {
          need();
          const [, id, reply] = /^#?(\d+)\s+([\s\S]+)$/.exec(args) || [];
          if (!id) return { text: 'Use /answer number your answer.' };
          const q = await brain.answer(id, reply);
          const sent = await deliverAnswer(q, reply);
          return { text: `🎓 Learned. The bot will answer "${clip(q.question, 80)}" itself next time.${sent ? `\nSent to ${sent} waiting customer${sent > 1 ? 's' : ''} on WhatsApp.` : ''}` };
        }
        case 'skip': {
          need();
          const q = await brain.dismiss(args.replace('#', ''));
          return { text: `Dropped #${q.id}.` };
        }
        case 'customer': case 'note': case 'forgetcustomer': {
          const [, phone, rest = ''] = /^\+?(\d{7,15})\s*([\s\S]*)$/.exec(args) || [];
          // "/customer Ama" is the old way of switching chats; leave it to the chat handler.
          if (!phone && name === 'customer') return;
          need();
          if (!phone) return { text: `Use /${name} followed by the number with country code, for example /${name} 233240000000${name === 'note' ? ' prefers pickup' : ''}` };
          if (name === 'forgetcustomer') { await brain.forgetCustomer(phone); return { text: `Forgot everything about +${phone}.` }; }
          const c = await brain.customer(phone);
          if (name === 'note') {
            if (!rest.trim()) return { text: 'Add the note after the number.' };
            c.notes = clip([c.notes, rest.trim()].filter(Boolean).join('. '), 500);
            if (c.fresh) { c.firstSeen = Date.now(); c.lastSeen = Date.now(); }
            brain.touch(phone);
            await brain.flush();
            return { text: `Noted for +${phone}. The bot will keep it in mind.` };
          }
          if (c.fresh) return { text: `No memory of +${phone} yet.` };
          const p = c.profile || {};
          return { text: [`+${phone}${c.name ? ', ' + c.name : ''}`, `Messages: ${c.messages}, last seen ${ago(c.lastSeen)}`,
            p.sizes?.length ? 'Sizes: ' + p.sizes.join(', ') : '', p.colours?.length ? 'Colours: ' + p.colours.join(', ') : '', p.chest ? `Chest: ${p.chest} in` : '',
            p.towns?.length ? 'Towns: ' + p.towns.join(', ') : '', p.liked?.length ? 'Interested in: ' + p.liked.join(', ') : '', p.orders?.length ? 'Orders: ' + p.orders.join(', ') : '',
            c.summary ? 'Earlier chats: ' + c.summary : '', c.notes ? 'Team notes: ' + c.notes : ''].filter(Boolean).join('\n') };
        }
        case 'orders': return { text: await websiteView('orders', args) };
        case 'sales': return { text: await websiteView('summary', args) };
        case 'lowstock': return { text: await websiteView('summary', 'today') };
        case 'ship': case 'setstatus': {
          const [, id, st = 'Shipped'] = /^#?(?:RD-)?(\d+)\s*(.*)$/i.exec(args) || [];
          const change = adminChange({ action: 'set_status', orderId: id, status: name === 'ship' ? 'Shipped' : STATUS_WORDS[st.trim().toLowerCase()] || st.trim() });
          return change.error ? { text: change.error } : confirmChange(change);
        }
        case 'stock': {
          const parts = args.split(/\s+/);
          if (parts.length < 4) return { text: 'Use /stock product colour size count, for example /stock 230gsmplaintshirt black L 12' };
          const quantity = parts.pop();
          const size = parts.pop();
          const [product, ...colour] = parts;
          const change = adminChange({ action: 'set_stock', productSlug: product, color: colour.join(' '), size, quantity }, (await shelf?.())?.products || []);
          return change.error ? { text: change.error } : confirmChange(change);
        }
        default: return;
      }
    } catch (error) {
      return { text: `❌ ${error.message}` };
    }
  }

  // Button presses for the prepared changes and learning offers.
  async function callback(data) {
    const [action, nonce] = String(data || '').split(':');
    if (!['adm', 'admx', 'learn', 'nolearn'].includes(action)) return;
    const item = pending.get(nonce);
    if (!item) return { text: 'This button has expired. Send the command again.' };
    pending.delete(nonce);
    if (action === 'admx') return { text: 'Cancelled. Nothing was changed.' };
    if (action === 'nolearn') return { text: 'OK, not saved.' };
    try {
      if (action === 'learn') {
        const q = await brain.answer(item.questionId, item.answer);
        return { text: `🎓 Learned. The bot will answer "${clip(q.question, 80)}" itself next time.` };
      }
      const c = item.change;
      const result = await request(config, '/api/integrations/admin', c.kind === 'status'
        ? { action: 'status', orderId: c.orderId, status: c.status }
        : { action: 'stock', productSlug: c.productSlug, color: c.color, size: c.size, quantity: c.quantity });
      return { text: `✅ ${result.message || 'Done.'}` };
    } catch (error) {
      return { text: `❌ ${error.message}` };
    }
  }

  return { handle, callback, offerLearning, confirmChange };
}
