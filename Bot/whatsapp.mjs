import { assist, storeRequest } from './assistant.mjs';
import { communityAddress, deliveryDetails, freshLocation } from './delivery.mjs';
import { SIZE_CHART } from './smart.mjs';
import { cachedRequest } from './store-client.mjs';
import { officialNumbers, paymentLines } from './brain.mjs';
import { DEFAULT_HANDOFF } from './voice.mjs';
import { briefOf } from './attend.mjs';
import { lookUpOrder, orderNumberIn, TRACK_WORDS } from './order-status.mjs';

const yes = /^(?:yes|yh|yeah|yep|yup|ya|sure|ok|okay|alright|correct|confirmed?|that'?s right|right|perfect|go ahead|proceed|yes please|yes,? (?:that'?s )?(?:right|correct|it))[.!👍 ]*$/iu;
// Not now: they are thinking, or will come back. No pushing, no list of products.
const later = /^(?:(?:ok(?:ay)?|alright|hmm+|oh|cool|fine)[\s,.]*)*(?:(?:i(?:'ll|’ll| will)|let me|lemme|make i)\s+(?:think(?: about (?:it|that))?|get back(?: to (?:you|u))?|text (?:you|u)(?: later)?|let (?:you|u) know|come back|check and (?:come|text|let).{0,20}))(?:\s+(?:first|later|soon|then|wai|ok))?[.!👍🙏 ]*$/iu;
const no = /^(?:no|nope|nah|not really|wrong|incorrect|no,? (?:that'?s )?wrong)[.! ]*$/i;
const ghanaPhone = /^(?:\+?233|0)\d{9}$/;
// "Hi", "Goodafternoon", "gud evening boss", "hello good morning": typed any way people type it.
const HELLO = '(?:h+i+|hey+|hello+|helo+|hallo|hiya|yo+|sup|howdy|gm|(?:g[ou]+d\\s*)?(?:mor+ning?|after?n+oo?n+|aftanoon|even+ing?)|g[ou]+d\\s*day)';
const greeting = new RegExp(`^${HELLO}(?:[\\s,.!]+${HELLO})?(?:[\\s,.!]+(?:there|boss|chale|charley|bro|sis|sir|madam|please|pls|redox(?: designx?)?|team|guys|all|dear)){0,2}[!.,👋🙏😊 ]*$`, 'iu');
// Their own greeting back, the short way: "Goodafternoon" gets "Afternoon".
const helloBack = text => (/mor+nin|\bgm\b/i.test(text) ? 'Morning' : /aft/i.test(text) ? 'Afternoon' : /even+in/i.test(text) ? 'Evening' : 'Hey');
const thanks = /^(?:thanks?|thank you(?: (?:so|very) much)?|thx|tnx|tnks|ty|much appreciated|ok(?:ay)? thanks?|alright thanks?|cool(?: thanks?)?|great|nice|bye|good ?bye|see you|later)[.!👍🙏😊 ]*$/iu;
const humanWord = /^(?:human|agent|staff|person|support|stop|customer (?:care|service)|real person)[.!? ]*$/i;
const humanPhrase = /\b(?:talk|speak|chat) (?:to|with) (?:a |an |the |some |your )?(?:human|person|agent|staff|someone|somebody|team|customer care|real person|manager|owner)\b|\bcustomer (?:care|service)\b|\breal person\b|\bcall me\b/i;
const sizeQuestion = /\b(?:what|which) size\b|\bsize (?:guide|chart)\b|\bwill (?:it|this|that|they) fit\b|\bhow (?:do|does) (?:it|the sizing|sizing) (?:run|fit)\b/i;
const notAName = /^(?:do|does|did|can|could|what|how|where|is|are|i|my|please|pls|yes|no|ok|okay|hi|hello|hey|thanks|which|when|why|have|any|send|show|deliver|delivery|pickup|price|human)\b/i;

// Asked plainly, the answer is always the truth. No AI call decides it.
const botQuestion = /\b(?:are|r) (?:yo)?u (?:really |just |even )?(?:an? )?(?:real |actual |live )?(?:bot|robot|chat ?bot|ai|a\.i\.?|human(?: being)?|person|machine|computer)\b|\b(?:is (?:this|it)|am i (?:talking|chatting|speaking|texting) (?:to|with)) (?:an? )?(?:real |actual |live )?(?:bot|robot|chat ?bot|ai|human(?: being)?|person|machine|computer)\b/i;
export const BOT_ANSWER = 'I’m the shop’s automated assistant. The team is here too, just say if u want one of them.';
// Small talk said a few different ways, picked by where the chat is, so it never repeats like a recording.
const pick = (s, options) => options[(s.history || []).length % options.length];
const CHECKING = ['Hold on, let me check', 'One sec, let me confirm that', 'Let me find out for u'];

// 'track' stays so buttons on older messages keep working.
const BUTTON_TEXT = { browse: 'What do you have in stock?', order: 'place an order', track: 'track my order', human: 'human', yes: 'yes', no: 'no', confirm: 'yes', change: 'change', delivery: 'delivery', pickup: 'pickup' };
const MENU = [{ id: 'browse', title: 'See what’s in stock' }, { id: 'order', title: 'Place an order' }, { id: 'human', title: 'Talk to a person' }];
const DELIVERY_BUTTON = { id: 'delivery', title: 'Deliver to me' };
const PICKUP_BUTTON = { id: 'pickup', title: 'Pick up at store' };
const orderWords = /^(?:(?:i(?:'d| would)? (?:like|want) to |can i |let me |how (?:do|can) i )?(?:place (?:an |my |a new )?order|make (?:an |a )?order|order(?: now)?|buy(?: now)?|checkout|check out)|i want to (?:order|buy))[.!? ]*$/i;
// "I have paid", "sent", "payment done": only while we wait for this customer's payment.
const paidClaim = /\b(?:i(?:'ve| have)? (?:just |already )?(?:paid|sent (?:it|the money|the payment|you the money)|made (?:the )?payment|transferred(?: it| the money)?)|(?:payment|momo|money|transfer) (?:is |has been )?(?:done|made|sent|completed?)|(?:already|just) paid|done paying|have paid)\b|^(?:paid|sent|payment (?:done|sent|made))[.!🙏👍✅ ]*$/iu;
const payQuestion = /\b(?:how (?:do|can|should|will|to) (?:i |we )?(?:pay|make (?:the )?payment)|payment (?:details?|method|options?|number|info)|(?:momo|mobile money|account|bank) (?:number|details?|no\.?|name)|where (?:do|should|can|will) (?:i|we) (?:pay|send (?:the )?money)|(?:send|give) (?:me )?(?:your|the) (?:momo|account|payment|bank)|can i pay|pay (?:by|with|via) (?:momo|mobile money|bank|transfer)|(?:send|give|drop|share|forward|text) (?:me |us )?(?:your |the |ur )?(?:momo|mobile money|account|payment|bank|merchant)(?: (?:number|details?|no\.?|name|info))?|how (?:do|can|should|will) (?:i|we) (?:send|transfer) (?:the |you |u )?(?:money|payment|cash|momo)|(?:i'?m|i am|am) ready to (?:pay|make (?:the )?payment)|i (?:want|wanna|would like) to (?:pay|make (?:the )?payment)|let me (?:pay|make (?:the )?payment)|(?:number|account) (?:to|i can|i should|we can) (?:pay|send)|what(?:'s| is) (?:your|the|ur) (?:momo|mobile money|account|payment|merchant|bank)|where (?:do|should|can|will) i send (?:it|the money|the payment|money))\b/i;
export const PAYMENT_THANKS = 'Okay thanks, let me confirm the payment then I’ll send your order number here.';
const pickupWord = /^(?:i(?:'ll| will)? )?(?:pick ?up|pickup|store pickup|pick up at (?:the |your )?store|collect(?:ion)?|i(?:'ll| will) (?:come|pass) (?:for|to pick) (?:it|them))[.! ]*$/i;
// Things a person should handle, caught without any AI call.
const ATTENTION = [
  [/\b(?:refund|money back|return (?:it|them|my)|exchange (?:it|them|my|for))\b/i, 'Refund or exchange request'],
  [/\b(?:complain|complaint|scam|fraud|cheat(?:ed)?|disappointed|annoyed|angry|nonsense|useless|rubbish|worst)\b/i, 'Unhappy customer'],
  [/\b(?:wrong (?:item|size|colou?r|order)|damaged|torn|ripped|faded|fading|shrunk|stain(?:s|ed)?|holes?|defect(?:ive)?|spoilt|spoiled|missing items?|bad quality|poor quality|(?:came|arrived) (?:with|bad|broken|damaged))\b/i, 'Problem with an order'],
  [/\b(?:(?:not|never|haven'?t|didn'?t) (?:received|arrived|delivered|come|get)|still (?:waiting|not)|delay(?:ed)?|late delivery)\b/i, 'Delivery problem'],
  [/\b(?:paid but|payment (?:failed|issue|problem|not)|double (?:charged|payment)|debited|deducted)\b/i, 'Payment problem'],
];
export function needsAttention(text) {
  return ATTENTION.find(([pattern]) => pattern.test(text))?.[1];
}

/** They ask for a person, or say they have paid (also used to decide what is worth an alert). */
export const wantsPerson = text => humanWord.test(String(text).trim()) || humanPhrase.test(text);
export const saysPaid = text => paidClaim.test(String(text).trim());

const first = name => String(name || '').trim().split(/\s+/)[0]?.replace(/[^\p{L}'-]/gu, '').slice(0, 20);
const titleCase = text => text.trim().replace(/\s+/g, ' ').replace(/(^|[\s'-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase());
const sizeGuideUrl = config => { try { return new URL('/size-guide', config.storeUrl).href; } catch { return ''; } };
const shopUrl = config => { try { return new URL('/shop', config.storeUrl).href; } catch { return ''; } };

/** The store pickup the website offers: the details, null when switched off, undefined when unknown. */
async function storePickup(config, request) {
  let timer;
  try {
    const slow = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('slow')), 4000); });
    // Cached briefly: instant for shoppers, and admin changes still show within two minutes.
    const info = await Promise.race([cachedRequest(request, config, '/api/integrations/info', 2 * 60000), slow]);
    const pickup = info?.delivery?.storePickup;
    if (!pickup) return undefined;
    return pickup.enabled && pickup.address ? pickup : null;
  } catch { return undefined; }
  finally { clearTimeout(timer); }
}
/** The exact payment details from the admin panel, with the amount when an order is waiting. */
export function paymentMessage(business, { total, confirmed = false } = {}) {
  const lines = paymentLines(business);
  if (!lines.length) return '';
  return [
    confirmed ? 'Your order is confirmed ✅' : '',
    total ? `Total to pay: *GHS ${total}*` : '',
    (confirmed || total ? '\n' : '') + (lines.length > 1 ? 'You can pay with:\n' : 'Please pay with ') + lines.join('\n'),
    business.paymentNote || 'Please use your name as the payment reference.',
    'Once you’ve paid, send the screenshot here and we’ll confirm it 🙏',
  ].filter(Boolean).join('\n');
}
// Long digit runs in a reply: phone, MoMo or account numbers.
export const numbersIn = text => (String(text || '').match(/\+?\d[\d \-]{7,}\d/g) || []).map(n => n.replace(/\D/g, '')).filter(n => n.length >= 9);
const pickupLines = p => [p.name, p.address, p.hours, p.readyTime, p.mapUrl && 'Directions: ' + p.mapUrl].filter(Boolean).join('\n');

function choose(s, i) {
  const loc = s.choices?.[i];
  if (!loc) return 'Which one is it? Just send me the number.';
  s.choice = loc;
  return { text: 'Is this right?\n' + [loc.town, s.extra, loc.city, loc.region].filter(Boolean).join(', '),
    buttons: [{ id: 'yes', title: 'Yes, that’s right' }, { id: 'no', title: 'No' }] };
}

// Handing over never silences the bot: the team is alerted and gets an inbox item ("paused" marks a chat
// the team is attending), and the bot keeps answering everything else alongside them.
const TEAM_ON_IT = 'Still on it, I’ll text u here';
export function handoff(s, reason, text = DEFAULT_HANDOFF, note = '') {
  const already = !!s.paused;
  s.paused = true;
  s.pauseReason = reason;
  s.handedOff = reason;
  if (reason === 'order') s.orderPending = true;
  if (note) s.attentionNote = note;
  delete s.awaiting;
  return already && reason !== 'order' ? TEAM_ON_IT : text;
}

// What the AI should know when a person is involved in this chat: what they are handling and what they said.
const TEAM_ABOUT = { human: 'the customer asked for a person', order: 'checking their order before the payment details are sent', unsupported: 'a request the bot cannot handle', staff: 'this chat' };
const TEAM_RECENT_MS = 30 * 60000;
export function teamAttending(s) {
  const recent = Date.now() - (s.takeoverAt || 0) < TEAM_RECENT_MS;
  if (!s.paused && !recent) return undefined;
  const said = (s.history || []).filter(m => m.staff).slice(-2).map(m => String(m.content).slice(0, 300));
  return {
    ...(s.paused ? { about: String(s.attentionNote || TEAM_ABOUT[s.pauseReason] || 'this chat').split('\n')[0].slice(0, 200) } : {}),
    ...(s.orderPending ? { orderPending: true } : {}),
    ...(said.length ? { lastTeamMessages: said } : {}),
  };
}

// A WhatsApp profile name that reads like a real name can be offered with one tap.
const plausibleName = name => /^[\p{L}][\p{L} .'-]{1,39}$/u.test(String(name || '').trim()) && String(name).trim().split(/\s+/).length <= 4;

async function review(s, config, request, from) {
  const d = s.draft;
  const pickup = s.fulfilment === 'pickup';
  if (!pickup && !d.shippingAddress) return 'Which street, landmark or station should we use?';
  if (!d.customerName) {
    s.awaiting = 'name';
    const question = 'What name should I put on the order?';
    return plausibleName(s.name) ? { text: question, buttons: [{ id: 'usename', title: ('Use ' + titleCase(s.name)).slice(0, 20) }] } : question;
  }
  if (!d.customerPhone) {
    const local = /^233\d{9}$/.test(from || '') ? '0' + from.slice(3) : '';
    const purpose = pickup ? 'order updates' : 'delivery calls';
    if (local) {
      s.awaiting = 'phone-confirm';
      s.suggestedPhone = local;
      return { text: `Should we use this number (${local}) for ${purpose}?`, buttons: [{ id: 'yes', title: 'Yes, use it' }, { id: 'no', title: 'Use another number' }] };
    }
    s.awaiting = 'phone';
    return `Which number should we use for ${purpose}?`;
  }
  delete s.awaiting;
  if (!d.items?.length) return 'Which ones do u want? Colour and size too.';
  const items = d.items.map(({ productName, ...item }) => item);
  // The website prices the basket and checks stock. Its reasons (sold out, too few left) go to the customer.
  const preview = async body => {
    try { return { p: await request(config, '/api/integrations/orders', body) }; }
    catch (error) {
      if (error?.code !== 'STORE_REQUEST') throw error;
      return { problem: `Sorry, I couldn’t price that: ${String(error.message).replace(/\s+/g, ' ').slice(0, 200)}\nCould you change it?` };
    }
  };
  let p;
  let store;
  if (pickup) {
    store = await storePickup(config, request);
    if (store === null) {
      delete s.fulfilment;
      s.askTown = true;
      return 'Pickup isn’t available right now but we can deliver. Which town or area?';
    }
    // Pricing only. The website checks stock and works out the total.
    const priced = await preview({ action: 'preview',
      order: { customerName: d.customerName, customerPhone: d.customerPhone, items, deliveryMode: 'pickup', storePickup: true, expectedDeliveryFee: 0, paymentMethod: 'CASH' } });
    if (priced.problem) return priced.problem;
    p = priced.p;
  } else {
    const loc = await freshLocation(s.selectedLocation, request, config);
    if (!loc) {
      const town = s.selectedLocation.town;
      delete s.selectedLocation;
      s.askTown = true;
      return `Let’s confirm your delivery town again. Which town or area is it? (Last time: ${town})`;
    }
    s.selectedLocation = loc;
    // Pricing only. Never expose or retain a signed payment token in this channel.
    const priced = await preview({ action: 'preview', locationToken: loc.token, locationConfirmed: true,
      order: { customerName: d.customerName, customerPhone: d.customerPhone, items,
        shippingAddress: d.shippingAddress, shippingCity: loc.region, deliveryMode: loc.deliveryMode, paymentMethod: 'CASH' } });
    if (priced.problem) return priced.problem;
    p = priced.p;
  }
  s.review = true;
  const where = pickup ? `Store pickup (free)${store ? ': ' + [store.name, store.address].filter(Boolean).join(', ') : ''}` : p.input.shippingAddress + ', ' + p.input.shippingCity;
  const summary = [p.input.customerName + (p.input.customerPhone ? ' · ' + p.input.customerPhone : ''), where,
    ...p.items.map(i => i.productName + ' ' + i.color + ' ' + i.size + ' ×' + i.quantity),
    ...(pickup ? [] : ['Delivery: GHS ' + p.deliveryFee]), 'Total: GHS ' + p.total, ...(d.gps && !pickup ? ['GPS: ' + d.gps] : [])].join('\n');
  s.orderSummary = summary;
  // What the admin panel needs to give the go-ahead and create the real order later.
  s.orderData = {
    input: p.input, total: p.total, subtotal: p.subtotal, deliveryFee: p.deliveryFee, fulfilment: pickup ? 'pickup' : 'delivery',
    place: pickup ? [store?.name, store?.address].filter(Boolean).join(', ') : p.input.shippingAddress + ', ' + p.input.shippingCity,
    items: p.items.map(i => ({ name: i.productName, color: i.color, size: i.size, quantity: i.quantity, unitPrice: i.unitPrice, lineTotal: i.lineTotal })),
    ...(d.gps && !pickup ? { gps: d.gps } : {}),
  };
  return { text: summary + '\nIs it correct?', buttons: [{ id: 'confirm', title: 'Yes, place it' }, { id: 'change', title: 'Change something' }] };
}

// The product's real name when known; older baskets only have the slug.
const itemsLine = items => items.map(i => `${i.quantity} × ${i.productName || String(i.productSlug).replace(/[-_]+/g, ' ')} (${i.color}, ${i.size})`).join('\n');

export async function customerReply({ session: s, text, from, config, buttonId, location, assistant = assist, request = storeRequest, brain, memory, settings = {} }) {
  const d = s.draft ||= {};
  const handoffText = settings.handoff || DEFAULT_HANDOFF;
  if (buttonId?.startsWith('loc:') && /^\d{1,2}$/.test(buttonId.slice(4))) text = String(Number(buttonId.slice(4)) + 1);
  else if (BUTTON_TEXT[buttonId]) text = BUTTON_TEXT[buttonId];
  text = String(text || '').trim();
  if (botQuestion.test(text)) return BOT_ANSWER;
  if (humanWord.test(text) || humanPhrase.test(text)) return handoff(s, 'human', handoffText);
  const trouble = !s.review && needsAttention(text);
  // What the team told the bot about this very customer: it follows that, not the standard lines.
  const brief = briefOf(memory);
  // An order number always gets its status, from any WhatsApp number. A complaint about it still goes to the team.
  const orderNumber = orderNumberIn(text, { asked: !!s.tracking });
  if (orderNumber) {
    delete s.tracking;
    const found = await lookUpOrder(orderNumber, { request, config });
    if (found.text) return trouble ? handoff(s, 'attention', found.text + '\n\n' + handoffText, trouble + ' (order RD-' + orderNumber + ')') : found.text;
    if (found.missing) return trouble ? handoff(s, 'attention', handoffText, trouble + ' (they mentioned RD-' + orderNumber + ', not found)')
      : 'I can’t find an order with the number RD-' + orderNumber + '. Check the number again, it’s in the message u got after paying.';
    // The website did not answer after a few tries: a person picks it up, quietly.
    return { waitTeam: true, note: 'Order status check for RD-' + orderNumber + ': the website lookup failed (' + (found.error?.message || 'no answer') + ')' };
  }
  if (trouble) return handoff(s, 'attention', handoffText, trouble);
  if (/^\/?reset$/i.test(text)) {
    for (const k of Object.keys(s)) if (!['name', 'phoneNumberId', 'lastInboundAt'].includes(k)) delete s[k];
    return 'Okay, let’s start again. What do u want?';
  }
  if (text.startsWith('/')) return 'Hey, what do u want?';

  if (TRACK_WORDS.test(text) && !s.review) {
    s.tracking = true;
    return 'What’s the order number? It starts with RD, like RD-123.';
  }
  delete s.tracking;

  // Answers to the order-details questions.
  if (s.awaiting === 'phone-confirm' && (yes.test(text) || no.test(text))) {
    if (yes.test(text)) { d.customerPhone = s.suggestedPhone; delete s.suggestedPhone; return review(s, config, request, from); }
    s.awaiting = 'phone';
    return 'Okay, which number should we call?';
  }
  if (['phone', 'phone-confirm'].includes(s.awaiting) && ghanaPhone.test(text.replace(/[\s()-]/g, ''))) {
    d.customerPhone = '0' + text.replace(/\D/g, '').slice(-9);
    delete s.suggestedPhone;
    return review(s, config, request, from);
  }
  if (s.awaiting === 'name' && buttonId === 'usename' && plausibleName(s.name)) {
    d.customerName = titleCase(s.name);
    return review(s, config, request, from);
  }
  if (s.awaiting === 'name' && /^[\p{L}][\p{L} .'-]{1,59}$/u.test(text) && text.split(/\s+/).length <= 4 && !notAName.test(text)) {
    d.customerName = titleCase(text);
    return review(s, config, request, from);
  }

  if (s.review && yes.test(text)) {
    delete s.review;
    const business = brain?.business?.() || {};
    // Automatic mode: payment details at once; the team only confirms the money arrived.
    // (Never for someone with instructions from the team: a special price would not be in this total.)
    if (settings.orders === 'auto' && !brief && paymentLines(business).length && brain?.inboxOpen && s.orderData) {
      (s.events ||= []).push({ kind: 'order' });
      return paymentMessage(business, { total: s.orderData.total, confirmed: true });
    }
    return handoff(s, 'order', 'Okay, let me check it quick, then I’ll send u the payment details here.');
  }
  if (s.review && (no.test(text) || /^change(?: something)?[.!]?$/i.test(text))) {
    delete s.review;
    return 'Okay, what should I change?';
  }
  delete s.review;
  if (s.choices && /^\d{1,2}$/.test(text)) return choose(s, Number(text) - 1);
  if (s.choice && yes.test(text)) {
    s.selectedLocation = { ...s.choice, confirmed: true };
    s.fulfilment = 'delivery';
    d.shippingAddress = s.extra || d.shippingAddress || '';
    delete s.choices; delete s.choice; delete s.extra;
    return review(s, config, request, from);
  }
  if (s.choice && no.test(text)) {
    delete s.choice; delete s.choices; delete s.extra;
    s.askTown = true;
    return 'Which town or area and region should we use?';
  }

  // Waiting for their payment and they say it is done: the team checks and confirms.
  if (s.awaitingPayment && paidClaim.test(text)) {
    s.paymentClaimedAt = Date.now();
    (s.events ||= []).push({ kind: 'payment', detail: 'Customer: ' + text.slice(0, 300) });
    return PAYMENT_THANKS;
  }
  // Payment details come word for word from the admin panel, never from the AI.
  // "Can I pay on delivery?" is a question about how we work, for the AI with the shop's rules, not a request for the numbers.
  if (payQuestion.test(text) && !/\b(?:on delivery|after delivery|when (?:it|i|they) (?:arrives?|receive|get)|cash on|pay later|half|part payment|installments?)\b/i.test(text)) {
    // Approve mode: payment details only after the team has checked the order.
    if (s.orderPending && settings.orders !== 'auto') return 'Still checking your order, I’ll send the payment details here once it’s done.';
    const answer = paymentMessage(brain?.business?.() || {}, { total: s.awaitingPayment ? s.orderData?.total : undefined });
    if (answer) return answer;
  }
  if (greeting.test(text) && !brief) {
    // Plain and short, the way the owner greets: no welcome speech, no name, no emoji.
    const back = (s.history || []).length > 2 || (memory?.messages || 0) > 2;
    return { text: `${helloBack(text)}, ${back ? pick(s, ['what do u want today?', 'what are u looking for?', 'which one do u want?']) : 'what do u want? U want a tee?'}`, buttons: MENU };
  }
  // Place an order: with a basket, choose delivery or store pickup; without one, say what to send.
  if (orderWords.test(text)) {
    const pickup = await storePickup(config, request);
    const buttons = pickup === null ? [DELIVERY_BUTTON] : [DELIVERY_BUTTON, PICKUP_BUTTON];
    if (d.items?.length) {
      return { text: `Okay, so that’s:\n${itemsLine(d.items)}\n\n${pickup === null ? 'Where should we deliver it?' : 'Should we deliver it or u’ll pick it up' + (pickup ? ' (free)' : '') + '?'}`, buttons };
    }
    s.ordering = true;
    const url = shopUrl(config);
    return { text: 'Okay, which one do u want? Colour, size and how many.'
      + (url ? `\nOr order on the site: ${url}` : ''), buttons: [MENU[0]] };
  }
  if (thanks.test(text) && !brief) return pick(s, ['Welcome', 'Anytime', 'No wahala']);
  if (later.test(text) && !brief) return pick(s, ['Okay, no wahala', 'Alright, just text me', 'Okay cool']);
  if (sizeQuestion.test(text) && !/\d{2}/.test(text)) {
    const chart = SIZE_CHART.map(([size, lo, hi]) => `${size} ${lo}–${hi}`).join(' · ');
    const url = sizeGuideUrl(config);
    return `What’s your chest in inches? Like "chest 40", then I’ll tell u your size.\nChest: ${chart} in${url ? `\nFull guide: ${url}` : ''}`;
  }
  if (pickupWord.test(text)) {
    if (!d.items?.length) {
      s.ordering = true;
      return 'Okay, u can pick it up at our store. Which one do u want? Colour, size and how many.';
    }
    const pickup = await storePickup(config, request);
    if (pickup === null) {
      s.askTown = true;
      return 'Pickup isn’t available right now but we can deliver. Which town or area?';
    }
    delete s.ordering;
    s.fulfilment = 'pickup';
    const next = await review(s, config, request, from);
    // Where to come, shown once, before the summary or the next question.
    const intro = `Okay, pickup.${pickup ? '\nCollect at:\n' + pickupLines(pickup) : ''}`;
    return typeof next === 'string' ? intro + '\n\n' + next : { ...next, text: intro + '\n\n' + next.text };
  }
  if (/^(?:yes,? )?(?:delivery|deliver(?: it)?(?: to me)?)(?: please)?[.!]*$/i.test(text)) {
    delete s.ordering;
    s.fulfilment = 'delivery';
    s.askTown = true;
    return 'Okay, which town or area?';
  }

  // A shared WhatsApp location pin.
  if (location) {
    const gps = [location.latitude, location.longitude].every(Number.isFinite) ? `${location.latitude},${location.longitude}` : '';
    if (gps) d.gps = gps;
    if (s.selectedLocation && !d.shippingAddress) {
      d.shippingAddress = [location.name, location.address].filter(Boolean).join(', ').slice(0, 100) || 'Shared location pin';
      return review(s, config, request, from);
    }
    if (!location.address && !location.name) {
      s.askTown = true;
      return 'Got it. What’s the name of the town or area?';
    }
  }

  const community = communityAddress(text);
  // A pasted location inside an already confirmed town can be a landmark.
  if (!community && s.selectedLocation && /^location\s*:/i.test(text)) {
    const details = deliveryDetails(text, s.selectedLocation, d);
    if (details) {
      Object.assign(d, details);
      return review(s, config, request, from);
    }
  }
  const pinPlace = location && !s.selectedLocation ? (location.address || location.name || '').slice(0, 90) : '';
  const place = pinPlace || community?.query || /^(?:delivery to|deliver to|town:|area:|location:)\s*(.{2,90})$/i.exec(text)?.[1]
    || (s.askTown && /^[\p{L}][\p{L}\d .,'-]{1,85}$/u.test(text) && text);
  let result;
  if (place) {
    result = { locations: await request(config, '/api/integrations/locations?query=' + encodeURIComponent(place)) };
  } else {
    if (s.selectedLocation) {
      const changes = deliveryDetails(text, s.selectedLocation, d);
      if (changes) {
        Object.assign(d, changes);
        return review(s, config, request, from);
      }
    }
    result = await assistant({ message: text, history: s.history || [], selectedLocation: s.selectedLocation, draft: d, customer: true, config, customerName: first(s.name || memory?.name) || undefined,
      brain, memory, style: settings.style || undefined, teamAttending: teamAttending(s),
      request: (c, path, body) => {
        if (body || !(path === '/api/integrations/info' || path.startsWith('/api/integrations/locations?'))) throw Error('Restricted action');
        return request(c, path);
      } });
  }
  if (result.locations) {
    delete s.choice;
    s.choices = result.locations.locations || [];
    s.extra = community ? [community.area, community.landmark].filter(Boolean).join(', ') : '';
    if (!s.choices.length) {
      s.askTown = true;
      return result.locations.mapUnavailable ? 'Which town and region is that?' : 'I couldn’t find that place. Which town and region?';
    }
    delete s.askTown;
    const credit = s.choices.some(x => x.source?.startsWith('OpenStreetMap')) ? '\n© OpenStreetMap contributors' : '';
    if (s.choices.length === 1) { const one = choose(s, 0); return { ...one, text: one.text + credit }; }
    return { text: 'Which one is it? Reply with the number.\n' + s.choices.map((x, i) => (i + 1) + '. ' + [x.town, x.city, x.region].filter(Boolean).join(', ')).join('\n') + credit,
      list: { button: 'Choose place', title: 'Places', rows: s.choices.slice(0, 10).map((x, i) => ({ id: 'loc:' + i, title: x.town, description: [x.city, x.region].filter(Boolean).join(', ') })) } };
  }
  delete s.choice;
  delete s.choices;
  delete s.extra;
  delete s.askTown;
  if (result.items) {
    d.items = result.items;
    if (s.selectedLocation && d.items.length && d.shippingAddress && d.customerPhone && d.customerName) return review(s, config, request, from);
  }
  if (result.handoff) {
    // A question the bot could not answer becomes training for the team.
    let question;
    if (result.handoff.question && settings.learn !== 'off' && brain) {
      try { question = await brain.ask(result.handoff.question, { phone: from, phoneNumberId: s.phoneNumberId, context: (s.history || []).slice(-4).map(m => (m.role === 'user' ? 'Customer: ' : 'Shop: ') + m.content).join('\n') }); }
      catch { /* the handoff still happens */ }
    }
    if (question) s.questionId = question.id;
    // Something it does not know: it asks the team in Telegram, and passes their answer on itself.
    const ask = String(result.handoff.question || '').trim();
    if (ask) {
      const open = s.asking?.question;
      s.asking = { question: (open && !open.includes(ask) ? open + '\n' + ask : open || ask).slice(-600), at: Date.now() };
      s.askNow = true;
      const again = !!s.paused;
      handoff(s, 'attention', '', result.handoff.reason + '\nQuestion: ' + ask);
      return again ? TEAM_ON_IT : settings.handoff && settings.handoff !== DEFAULT_HANDOFF ? settings.handoff : pick(s, CHECKING);
    }
    return handoff(s, 'attention', handoffText, result.handoff.reason + (result.handoff.question ? `\nQuestion: ${result.handoff.question}` : ''));
  }
  // The AI could not answer, even after several tries: a person answers instead. The customer is never asked to send it again.
  if (result.waitTeam) return { waitTeam: true, degraded: true, error: result.error, note: result.note || 'The bot could not answer this' };
  if (!result.reply || /\b(?:payment (?:confirmed|received)|order (?:placed|saved|created)|send \/retry)\b/i.test(result.reply)) return handoff(s, 'unsupported', handoffText);
  // A phone, MoMo or account number the team never gave the bot must never reach a customer.
  const business = brain?.business?.() || {};
  const known = [...officialNumbers(business), from, ...numbersIn(text), ...numbersIn((s.history || []).map(m => m.content).join('\n'))].map(n => String(n || '').slice(-9));
  if (numbersIn(result.reply).some(n => !known.includes(n.slice(-9)))) {
    console.warn('[whatsapp] blocked a reply with a number that is not in the shop settings');
    return paymentMessage(business) && /\b(?:pay|payment|momo|mobile money|account|bank|transfer)\b/i.test(text + ' ' + result.reply)
      ? paymentMessage(business, { total: s.awaitingPayment ? s.orderData?.total : undefined })
      : handoff(s, 'attention', handoffText, 'The bot stopped a reply that had a number not in the shop settings.');
  }
  if (/\b(town|which area|where should we deliver)\b/i.test(result.reply)) s.askTown = true;
  // The basket is known and the next step is delivery or pickup: make it one tap.
  const asked = /\b(?:deliver|pick ?up|collect)/i.test(result.reply);
  if ((s.ordering || asked) && result.items?.length && !s.selectedLocation && !result.degraded && !s.askTown) {
    delete s.ordering;
    return { text: result.reply + (asked ? '' : '\n\nShould we deliver it or u’ll pick it up?'), buttons: [DELIVERY_BUTTON, PICKUP_BUTTON] };
  }
  return result.degraded ? { text: result.reply, degraded: true, error: result.error, ...(result.unanswered ? { unanswered: true } : {}) } : result.reply;
}
