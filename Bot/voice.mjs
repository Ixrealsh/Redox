// How the shop sounds. Every message a customer or admin sees passes through
// humanize(), so no model (strong or weak) can send dashes, markdown or the
// stock phrases that make a chat feel automated.
// It never hides what the bot is: an honest "I'm the shop's automated assistant" always goes through.

const OPENERS = /^(?:certainly|absolutely|of course|great question|good question|sure thing|i'?d be (?:happy|glad) to help(?: you)?(?: with that)?|i understand(?: your concern)?|thank you for (?:reaching out|your (?:message|inquiry|enquiry)))[!.,]?\s+/i;
const CLOSERS = /\s*(?:(?:i )?hope (?:this|that) helps[!.]?|let me know if (?:you have any (?:other|more|further) questions|there'?s anything else(?: i can help (?:you )?with)?)[!.]?|feel free to (?:ask|reach out|let me know)[^.!?\n]*[.!]?|is there anything else i can (?:help|assist) (?:you )?with(?: today)?\?|don'?t hesitate to [^.!?\n]*[.!]?)\s*$/i;
const AI_SELF = /\b(?:as an ai(?: language model| assistant)?|as a (?:virtual|digital) assistant|as a language model)\b[,]?\s*/gi;

const isRangeEnd = word => /^\d+(?:\.\d+)?$/.test(word) || /^(?:XXS|XS|S|M|L|XL|XXL|XXXL|[2-5]XL)$/.test(word);

// WhatsApp shows *text* as bold. Keep it for the few things a reader scans for.
const MAX_BOLD = 3;
const KEY_FACTS = [
  /\bTotal:\s*GHS\s?\d+(?:,\d{3})*(?:\.\d{1,2})?/g,
  /\bGHS\s?\d+(?:,\d{3})*(?:\.\d{1,2})?/g,
  /\bRD-\d{1,12}\b/g,
];

// Bold at most MAX_BOLD key facts. Model bold is kept if it is short; otherwise
// the prices, totals and order numbers are bolded, in that order of importance.
export function emphasize(text) {
  const spans = [...text.matchAll(/\*([^*\n]{1,60})\*/g)];
  if (spans.length) {
    let kept = 0;
    return text.replace(/\*([^*\n]{1,60})\*/g, (m, inner) => (++kept <= MAX_BOLD && !/^\s|\s$/.test(inner) ? `*${inner}*` : inner));
  }
  const taken = [];
  for (const pattern of KEY_FACTS) {
    for (const m of text.matchAll(pattern)) {
      if (taken.length >= MAX_BOLD) break;
      if (taken.some(([s, e]) => m.index < e && m.index + m[0].length > s)) continue;
      taken.push([m.index, m.index + m[0].length]);
    }
  }
  // Leave a single short answer plain when the whole message is the fact.
  if (!taken.length || text.length < 25) return text;
  let out = text;
  for (const [s, e] of taken.sort((a, b) => b[0] - a[0])) out = out.slice(0, s) + '*' + out.slice(s, e) + '*' + out.slice(e);
  return out;
}

// channel 'whatsapp' keeps *bold* for key facts; 'plain' removes all emphasis.
export function humanize(input, { channel = 'whatsapp' } = {}) {
  let text = String(input ?? '');
  if (!text.trim()) return '';
  text = text
    .replace(/\r\n?/g, '\n')
    // Markdown bold becomes WhatsApp bold; other markdown is removed.
    .replace(/\*\*(.+?)\*\*/g, '*$1*').replace(/__(.+?)__/g, '*$1*').replace(/`{1,3}([^`]*)`{1,3}/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    // Bulleted lines become plain lines.
    .replace(/^[ \t]*[-–—•*▪◦·]\s+/gm, '')
    // Ranges: "S–XL", "36–38", "36 - 38" read better as "to".
    .replace(/([\p{L}\d]+(?:\.\d+)?)(\s*[–—]\s*|\s+-\s+)([\p{L}\d]+(?:\.\d+)?)/gu, (m, a, dash, b) => isRangeEnd(a) && isRangeEnd(b) ? `${a} to ${b}` : m)
    // Every other dash used as punctuation becomes a comma.
    .replace(/\s*[–—]+\s*/g, ', ')
    .replace(/\s+-{1,2}\s+/g, ', ')
    .replace(AI_SELF, '');
  // Stock phrases at the start or end of the whole message.
  for (let i = 0; i < 2; i++) text = text.replace(OPENERS, '').replace(CLOSERS, '');
  text = text
    .replace(/,\s*,/g, ',').replace(/,\s*([.!?:])/g, '$1').replace(/^\s*,\s*/gm, '').replace(/\s*,\s*$/gm, '')
    .replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n')
    .split('\n').map(line => line.trim()).join('\n').trim()
    .replace(/^\p{Ll}/u, c => c.toUpperCase());
  return channel === 'plain' ? text.replace(/\*([^*\n]+)\*/g, '$1') : emphasize(text);
}

// A WhatsApp message as it goes out. A quick reply of a line or two has no bold, like anyone texting;
// an order summary, payment details or an order number keep the bold, because people look for them.
export function chatText(text, { plain = false } = {}) {
  const short = String(text ?? '').split('\n').filter(line => line.trim()).length <= 2;
  return humanize(text, { channel: plain || (short && !/\bRD-\d/.test(String(text))) ? 'plain' : 'whatsapp' });
}

/** How long a person would take to read a message and type an answer of this length: 2 to 9 seconds. */
export const typingTime = (length, msPerChar) => (msPerChar > 0 ? Math.min(9000, Math.max(2000, 1200 + length * msPerChar)) : 0);

// What the shop tells a customer when a person is taking over.
export const DEFAULT_HANDOFF = 'Give me a moment, let me get someone to sort this out for you 🙏';
