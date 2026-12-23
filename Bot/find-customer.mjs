// "Attend to @yaw_demo", "attend to this guy +233 24 000 0000", "stop attending to Ama": what the owner types
// in Telegram, understood without any AI, and matched to the WhatsApp chats by username, name or number.
const ATTEND = /\b(?:attend(?:ing)?|take ?over|give (?:the |this |that )?(?:bot )?access|tag)\b/i;
// These mean the same only next to a number or @username; otherwise they may be part of a pasted customer message.
const ATTEND_TO = /\b(?:handle|serve|answer|respond|talk to|chat with|help)\b/i;
const STOP = /\b(?:stop|don['’]?t|do not|never|no longer|leave|quit)\b/i;
const STOP_TO = /\bstop (?:reply|answer|attend|talk|chatt?|respond|messag|text)ing\b/i;
const NUMBER = /(?:\+|\b)\d[\d\s().-]{7,18}\d\b/;
const USERNAME = /(?:^|[\s(,:])@([A-Za-z0-9._]{3,35})/;
const FILLER = new Set(('attend attending to the this that these those a an guy guys person people customer client man woman lady boy girl one someone somebody anyone for me my please pls plz kindly now bot you u can could will let should i want ' +
  'on in whatsapp chat chatting with over take takeover give access tag only just alone stop dont not never do no longer leave quit him her them he she they called named name is and also too again back handle serve answer respond talk help how what where when who which ' +
  'the replying answering responding talking texting messaging reply hey hi hello ok okay so then from').split(' '));
const words = text => plain(text).split(' ').filter(Boolean);
/** Lower case letters and digits only: styled letters, accents and emoji in WhatsApp names do not get in the way. */
export const plain = text => String(text || '').normalize('NFKD').replace(/\p{M}/gu, '').replace(/['’]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** null when the text is not about who the bot attends to. Otherwise { action: 'attend' | 'stop', number, username, name, only, brief }. */
export function attendRequest(text) {
  const t = String(text || '').trim();
  if (!t || t.length > 600 || t.startsWith('/')) return null;
  const number = NUMBER.exec(t);
  const username = USERNAME.exec(t);
  const target = number || username;
  const attend = ATTEND.test(t) || (target && ATTEND_TO.test(t));
  if (!attend && !STOP_TO.test(t)) return null;
  // A customer's own words pasted here ("please attend to me") are for the reply writer.
  if (!target && /\b(?:attend(?:ing)?) to (?:me|us)\b/i.test(t)) return null;
  const verb = t.search(ATTEND);
  const stop = STOP_TO.test(t) || (STOP.test(t) && (verb < 0 || t.search(STOP) < verb));
  // Anything after the person ("…, offer him 45 each") is the instruction for them.
  let head = t;
  let brief = '';
  if (target) brief = t.slice(target.index + target[0].length);
  else {
    const cut = /[,:;\n]|\s(?:and|then)\s+(?=(?:tell|offer|give|ask|say|let|make|sell|help|find|get|show|send)\b)/i.exec(t);
    if (cut) { head = t.slice(0, cut.index); brief = t.slice(cut.index + cut[0].length); }
  }
  brief = brief.replace(/^[\s,:;.!-]*(?:and\s+|then\s+)?/i, '').trim();
  if (words(brief).filter(w => !FILLER.has(w)).length < 2 || stop) brief = '';
  return { action: stop ? 'stop' : 'attend', number: number?.[0].trim() || '', username: username?.[1].replace(/\.$/, '') || '', only: /\bonly\b/i.test(target ? t.slice(0, target.index + target[0].length + 12) : head),
    name: target ? '' : words(head).filter(w => !FILLER.has(w)).join(' '), brief };
}

/**
 * Chats matching a name or @username, best first: { people, mentions }. people matched by who they are;
 * mentions are chats where the word was only written ("the Tamale guy"), offered but never assumed.
 */
export function matchCustomers(chats, query) {
  const q = plain(String(query || '').replace(/^@/, ''));
  if (!q) return { people: [], mentions: [] };
  const parts = q.split(' ');
  const squash = v => plain(v).replace(/ /g, '');
  const score = c => {
    const name = plain(c.name);
    const user = squash(c.username);
    const flat = q.replace(/ /g, '');
    if (user && user === flat) return 100;
    if (name && (name === q || squash(name) === flat)) return 90;
    const tokens = name.split(' ');
    if (name && parts.every(p => tokens.includes(p))) return 80;
    if (name && parts.every(p => p.length > 1 && tokens.some(t => t.startsWith(p)))) return 70;
    if (flat.length > 2 && (user.includes(flat) || squash(name).includes(flat))) return 50;
    return 0;
  };
  const ranked = chats.map(c => ({ c, n: score(c) })).filter(r => r.n).sort((a, b) => b.n - a.n);
  const top = ranked[0]?.n || 0;
  // An exact name or username settles it when only one person has it; otherwise everyone close is offered.
  const people = (top >= 90 ? ranked.filter(r => r.n === top) : ranked).map(r => r.c);
  const mentions = people.length || q.length < 4 ? [] : chats.filter(c => { const said = ' ' + plain((c.history || []).map(m => m.content).join(' ')) + ' '; return parts.every(p => said.includes(' ' + p + ' ')); });
  return { people, mentions };
}
