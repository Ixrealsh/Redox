import { assist, storeRequest } from './assistant.mjs';
import { communityAddress, deliveryDetails, freshLocation } from './delivery.mjs';
import { SIZE_CHART } from './smart.mjs';
import { DEFAULT_HANDOFF } from './voice.mjs';

const yes = /^(?:yes|yh|yeah|yep|yup|ya|sure|ok|okay|alright|correct|confirmed?|that'?s right|right|perfect|go ahead|proceed|yes please|yes,? (?:that'?s )?(?:right|correct|it))[.!👍 ]*$/iu;
const no = /^(?:no|nope|nah|not really|wrong|incorrect|no,? (?:that'?s )?wrong)[.! ]*$/i;
const phone = value => String(value || '').replace(/\D/g, '').replace(/^0(?=\d{9}$)/, '233');
const ghanaPhone = /^(?:\+?233|0)\d{9}$/;
const greeting = /^(?:h+i+|hey+|hello+|helo|hiya|yo|sup|howdy|good (?:morning|afternoon|evening|day)|morning|afternoon|evening)(?:\s+(?:there|boss|chale|bro|sis|redox(?: designx?)?|team|guys|all|dear))?[!.,👋🙏😊 ]*$/iu;
const thanks = /^(?:thanks?|thank you(?: (?:so|very) much)?|thx|tnx|tnks|ty|much appreciated|ok(?:ay)? thanks?|alright thanks?|cool(?: thanks?)?|great|nice|bye|good ?bye|see you|later)[.!👍🙏😊 ]*$/iu;
const humanWord = /^(?:human|agent|staff|person|support|stop|customer (?:care|service)|real person)[.!? ]*$/i;
const humanPhrase = /\b(?:talk|speak|chat) (?:to|with) (?:a |an |the |some |your )?(?:human|person|agent|staff|someone|somebody|team|customer care|real person|manager|owner)\b|\bcustomer (?:care|service)\b|\breal person\b|\bcall me\b/i;
const sizeQuestion = /\b(?:what|which) size\b|\bsize (?:guide|chart)\b|\bwill (?:it|this|that|they) fit\b|\bhow (?:do|does) (?:it|the sizing|sizing) (?:run|fit)\b/i;
const notAName = /^(?:do|does|did|can|could|what|how|where|is|are|i|my|please|pls|yes|no|ok|okay|hi|hello|hey|thanks|which|when|why|have|any|send|show|deliver|delivery|pickup|price|human)\b/i;

const BUTTON_TEXT = { browse: 'What do you have in stock?', track: 'track my order', human: 'human', yes: 'yes', no: 'no', confirm: 'yes', change: 'change' };
const MENU = [{ id: 'browse', title: 'See what’s in stock' }, { id: 'track', title: 'Track my order' }, { id: 'human', title: 'Talk to a person' }];
// Things a person should handle, caught without any AI call.
const ATTENTION = [
  [/\b(?:refund|money back|return (?:it|them|my)|exchange (?:it|them|my|for))\b/i, 'Refund or exchange request'],
  [/\b(?:complain|complaint|scam|fraud|cheat(?:ed)?|disappointed|annoyed|angry|nonsense|useless|rubbish|worst)\b/i, 'Unhappy customer'],
  [/\b(?:wrong (?:item|size|colou?r|order)|damaged|torn|ripped|faded|fading|shrunk|stain(?:s|ed)?|holes?|defect(?:ive)?|spoilt|spoiled|missing items?|bad quality|poor quality|(?:came|arrived) (?:with|bad|broken|damaged))\b/i, 'Problem with an order'],
  [/\b(?:(?:not|never|haven'?t|didn'?t) (?:received|arrived|delivered|come|get)|still (?:waiting|not)|delay(?:ed)?|late delivery|where is my (?:order|package|parcel))\b/i, 'Delivery problem'],
  [/\b(?:paid but|payment (?:failed|issue|problem|not)|double (?:charged|payment)|debited|deducted)\b/i, 'Payment problem'],
];
export function needsAttention(text) {
  return ATTENTION.find(([pattern]) => pattern.test(text))?.[1];
}

const first = name => String(name || '').trim().split(/\s+/)[0]?.replace(/[^\p{L}'-]/gu, '').slice(0, 20);
const titleCase = text => text.trim().replace(/\s+/g, ' ').replace(/(^|[\s'-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase());
const sizeGuideUrl = config => { try { return new URL('/size-guide', config.storeUrl).href; } catch { return ''; } };

function choose(s, i) {
  const loc = s.choices?.[i];
  if (!loc) return 'Please choose one of the listed numbers.';
  s.choice = loc;
  return { text: 'Is this right?\n' + [loc.town, s.extra, loc.city, loc.region].filter(Boolean).join(', '),
    buttons: [{ id: 'yes', title: 'Yes, that’s right' }, { id: 'no', title: 'No' }] };
}

function handoff(s, reason, text = DEFAULT_HANDOFF, note = '') {
  s.paused = true;
  s.pauseReason = reason;
  if (note) s.attentionNote = note;
  delete s.awaiting;
  return text;
}

async function review(s, config, request, from) {
  const d = s.draft;
  if (!d.shippingAddress) return 'Which street, landmark or station should we use?';
  if (!d.customerName) { s.awaiting = 'name'; return 'What name should we put on the order?'; }
  if (!d.customerPhone) {
    const local = /^233\d{9}$/.test(from || '') ? '0' + from.slice(3) : '';
    if (local) {
      s.awaiting = 'phone-confirm';
      s.suggestedPhone = local;
      return { text: `Should we use this WhatsApp number (${local}) for delivery calls?`, buttons: [{ id: 'yes', title: 'Yes, use it' }, { id: 'no', title: 'Use another number' }] };
    }
    s.awaiting = 'phone';
    return 'What’s the best phone number for delivery?';
  }
  delete s.awaiting;
  if (!d.items?.length) return 'Which items, colours and sizes would you like?';
  const loc = await freshLocation(s.selectedLocation, request, config);
  if (!loc) {
    const town = s.selectedLocation.town;
    delete s.selectedLocation;
    s.askTown = true;
    return `Let’s confirm your delivery town again. Which town or area is it? (Last time: ${town})`;
  }
  s.selectedLocation = loc;
  // Pricing only. Never expose or retain a signed payment token in this channel.
  const p = await request(config, '/api/integrations/orders', {
    action: 'preview', locationToken: loc.token, locationConfirmed: true,
    order: { customerName: d.customerName, customerPhone: d.customerPhone, items: d.items,
      shippingAddress: d.shippingAddress, shippingCity: loc.region, deliveryMode: loc.deliveryMode, paymentMethod: 'CASH' }
  });
  s.review = true;
  const summary = [p.input.customerName + ' · ' + p.input.customerPhone, p.input.shippingAddress + ', ' + p.input.shippingCity,
    ...p.items.map(i => i.productName + ' ' + i.color + ' ' + i.size + ' ×' + i.quantity),
    'Delivery: GHS ' + p.deliveryFee, 'Total: GHS ' + p.total, ...(d.gps ? ['GPS: ' + d.gps] : [])].join('\n');
  s.orderSummary = summary;
  return { text: summary + '\nIs everything correct?', buttons: [{ id: 'confirm', title: 'Yes, place it' }, { id: 'change', title: 'Change something' }] };
}

const itemsLine = items => items.map(i => `${i.quantity} × ${String(i.productSlug).replace(/[-_]+/g, ' ')} (${i.color}, ${i.size})`).join('\n');

export async function customerReply({ session: s, text, from, config, buttonId, location, assistant = assist, request = storeRequest, brain, memory, settings = {} }) {
  const d = s.draft ||= {};
  const handoffText = settings.handoff || DEFAULT_HANDOFF;
  if (buttonId?.startsWith('loc:') && /^\d{1,2}$/.test(buttonId.slice(4))) text = String(Number(buttonId.slice(4)) + 1);
  else if (BUTTON_TEXT[buttonId]) text = BUTTON_TEXT[buttonId];
  text = String(text || '').trim();
  if (humanWord.test(text) || humanPhrase.test(text)) return handoff(s, 'human', handoffText);
  const trouble = !s.review && needsAttention(text);
  if (trouble) return handoff(s, 'attention', handoffText, trouble);
  if (/^\/?reset$/i.test(text)) {
    for (const k of Object.keys(s)) if (!['name', 'phoneNumberId', 'lastInboundAt'].includes(k)) delete s[k];
    return 'Let’s start again. What do you need?';
  }
  if (text.startsWith('/')) return 'Send your question or type human for help.';

  const ref = /\bRD[- ]?(\d{1,12})\b/i.exec(text);
  if (ref || (s.tracking && /^#?\d{1,12}$/.test(text))) {
    delete s.tracking;
    const id = ref?.[1] || text.replace('#', '');
    const unavailable = 'I couldn’t match that order to this WhatsApp number. Check the RD number, or type human and we’ll help.';
    try {
      const { order } = await request(config, '/api/integrations/orders?reference=RD-' + id);
      if (!order || phone(order.customerPhone) !== from || String(order.id) !== id) return unavailable;
      return 'RD-' + id + ' · ' + order.status + '\nPayment: ' + order.paymentStatus + '\nTotal: GHS ' + order.price;
    } catch { return unavailable; }
  }
  if (/\b(track|order status|where is my order|check my order|status of my order)\b/i.test(text) && !s.review) {
    s.tracking = true;
    return 'Sure. What’s your RD order number? It looks like RD-123.';
  }
  delete s.tracking;

  // Answers to the order-details questions.
  if (s.awaiting === 'phone-confirm' && (yes.test(text) || no.test(text))) {
    if (yes.test(text)) { d.customerPhone = s.suggestedPhone; delete s.suggestedPhone; return review(s, config, request, from); }
    s.awaiting = 'phone';
    return 'No problem. Which number should we call for delivery?';
  }
  if (['phone', 'phone-confirm'].includes(s.awaiting) && ghanaPhone.test(text.replace(/[\s()-]/g, ''))) {
    d.customerPhone = '0' + text.replace(/\D/g, '').slice(-9);
    delete s.suggestedPhone;
    return review(s, config, request, from);
  }
  if (s.awaiting === 'name' && /^[\p{L}][\p{L} .'-]{1,59}$/u.test(text) && text.split(/\s+/).length <= 4 && !notAName.test(text)) {
    d.customerName = titleCase(text);
    return review(s, config, request, from);
  }

  if (s.review && yes.test(text)) {
    delete s.review;
    return handoff(s, 'order', 'Great, your order is with our team now 🙌 An admin will confirm payment and delivery with you right here within a few minutes.');
  }
  if (s.review && /^change(?: something)?[.!]?$/i.test(text)) {
    delete s.review;
    return 'Sure. What should we change? You can send different items, another town, or a new name or number.';
  }
  delete s.review;
  if (s.choices && /^\d{1,2}$/.test(text)) return choose(s, Number(text) - 1);
  if (s.choice && yes.test(text)) {
    s.selectedLocation = { ...s.choice, confirmed: true };
    d.shippingAddress = s.extra || d.shippingAddress || '';
    delete s.choices; delete s.choice; delete s.extra;
    return review(s, config, request, from);
  }
  if (s.choice && no.test(text)) {
    delete s.choice; delete s.choices; delete s.extra;
    s.askTown = true;
    return 'Which town or area and region should we use?';
  }

  if (greeting.test(text)) {
    const name = first(s.name || memory?.name);
    const back = (s.history || []).length > 2 || (memory?.messages || 0) > 2;
    return { text: back ? `Hey${name ? ' ' + name : ''}, welcome back! What can I get you today?`
      : `Hi${name ? ' ' + name : ''}! 👋 Welcome to REDOX DESIGNX. What are you looking for today?`, buttons: MENU };
  }
  if (thanks.test(text)) return 'You’re welcome! 😊 Message anytime you need something.';
  if (sizeQuestion.test(text) && !/\d{2}/.test(text)) {
    const chart = SIZE_CHART.map(([size, lo, hi]) => `${size} ${lo}–${hi}`).join(' · ');
    const url = sizeGuideUrl(config);
    return `Our tops have a boxy fit and run true to size. Send your chest measurement in inches (like "chest 40") and I’ll tell you your size.\nChest: ${chart} in${url ? `\nFull guide: ${url}` : ''}`;
  }
  if (/^(?:i(?:'ll| will)? )?(?:pick ?up|pickup|collect(?:ion)?|i(?:'ll| will) (?:come|pass) (?:for|to pick) (?:it|them))[.! ]*$/i.test(text) && d.items?.length) {
    s.orderSummary = 'Pickup\n' + itemsLine(d.items);
    return handoff(s, 'order', `Pickup it is! Your items:\n${itemsLine(d.items)}\nI’ve connected you to an admin, they’ll confirm the total, payment and pickup time with you within a few minutes.`);
  }
  if (/^(yes )?delivery$/i.test(text)) {
    s.askTown = true;
    return 'Which town or area should we deliver to?';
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
      return 'Thanks for the pin! What’s the name of the town or area?';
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
      brain, memory, style: settings.style || undefined,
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
      return result.locations.mapUnavailable ? 'I can’t search places right now. Could you send your town and region, please?' : 'I couldn’t find that place. Could you send your town and region, please?';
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
    return handoff(s, 'attention', handoffText, result.handoff.reason + (result.handoff.question ? `\nQuestion: ${result.handoff.question}` : ''));
  }
  if (!result.reply || /\b(?:payment (?:confirmed|received)|order (?:placed|saved|created)|send \/retry)\b/i.test(result.reply)) return handoff(s, 'unsupported', handoffText);
  if (/\b(town|which area|where should we deliver)\b/i.test(result.reply)) s.askTown = true;
  return result.degraded ? { text: result.reply, degraded: true, error: result.error } : result.reply;
}
