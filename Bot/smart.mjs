// Deterministic helpers. They understand the shopper, pick the relevant products
// and repair sloppy model output, so a small or failing model still gives a
// correct, useful answer. Nothing here invents stock, prices or policies: every
// fact comes from the live shelf passed in.

const SYNONYMS = [
  [/\bt[\s-]?shirts?\b|\btshirts?\b|\btees?\b/g, 'tshirt'],
  [/\bhood(?:y|ie|ies|ys)\b/g, 'hoodie'],
  [/\bsweat[\s-]?shirts?\b|\bcrew[\s-]?necks?\b|\bsweaters?\b|\bpullovers?\b/g, 'sweatshirt'],
  [/\btrack(?:er|ers)\b|\btruck(?:er|ers)\b/g, 'trucker'],
  [/\bjoggers?\b|\bsweat[\s-]?pants\b|\btrack[\s-]?pants\b|\btrousers?\b|\bpants\b/g, 'joggers'],
  [/\bcaps?\b|\bhats?\b|\bfaze\s?cap\b/g, 'cap'],
  [/\bpolos?\b/g, 'polo'],
  [/\bsinglets?\b|\btank[\s-]?tops?\b|\btanks?\b|\bvests?\b/g, 'tank'],
  [/\bshorts?\b/g, 'shorts'],
  [/\bgray\b/g, 'grey'],
  [/\boversized?\b|\bbaggy\b|\bboxy\b/g, 'oversized'],
];

const STOP = new Set(('a an the and or but if of in on at to for from with by is are was be been it its this that these those i me my we our you your he she they them ' +
  'do does did have has had can could would should will shall may might must please pls plz kindly want need looking look like get got give send show tell ' +
  'any some much many how what which who where when why price prices cost costs available availability stock instock still left there here ' +
  'hi hello hey good morning afternoon evening thanks thank ok okay yes no yeah yh just also too very really so then than more less about ' +
  'size sizes colour colours color colors one ones item items thing things buy order ordering wear sell selling have u ur pls abeg chale bro sis boss ' +
  'ghs gh cedis cedi ghc each per piece pieces pcs unit units quantity qty under below above over max budget').split(/\s+/));

export const COLOURS = ['black', 'white', 'off white', 'cream', 'beige', 'grey', 'charcoal', 'navy', 'blue', 'sky blue', 'baby blue', 'red', 'maroon', 'burgundy',
  'wine', 'green', 'olive', 'army green', 'mint', 'teal', 'khaki', 'sand', 'stone', 'brown', 'chocolate', 'tan', 'camel', 'pink', 'purple', 'lilac', 'lavender',
  'yellow', 'mustard', 'gold', 'orange', 'peach', 'silver', 'multi'];

const SIZE_WORDS = [[/\bextra[\s-]?small\b/, 'XS'], [/\bextra[\s-]?large\b/, 'XL'], [/\bdouble[\s-]?xl\b/, 'XXL'], [/\bsmall\b/, 'S'], [/\bmedium\b/, 'M'], [/\blarge\b/, 'L']];
const NUMBER_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, dozen: 12 };

// The website size guide (inches, chest). Kept in step with policies.md.
export const SIZE_CHART = [['XS', 34, 36], ['S', 36, 38], ['M', 38, 40], ['L', 40, 42], ['XL', 42, 45]];

export function normalize(text) {
  let value = String(text || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
  for (const [pattern, word] of SYNONYMS) value = value.replace(pattern, word);
  return value;
}

export function tokens(text) {
  return normalize(text).split(/[^a-z0-9]+/).filter(t => t.length > 1 && !STOP.has(t) && !/^\d{1,2}$/.test(t));
}

export function canonicalSize(value) {
  const v = String(value || '').trim().toUpperCase().replace(/\s+/g, '');
  return ({ XXXL: '3XL', '2XL': 'XXL', SMALL: 'S', MEDIUM: 'M', LARGE: 'L', EXTRALARGE: 'XL', EXTRASMALL: 'XS' })[v] || v;
}

// Sizes, colours, quantity, budget, fabric weight and chest measurement the shopper mentioned.
export function extractFacts(text) {
  const raw = String(text || '');
  const t = normalize(raw);
  const facts = {};
  const sizes = new Set();
  for (const m of t.matchAll(/\b(xxs|xs|xxxl|xxl|xl|[2-5]xl)\b/g)) sizes.add(canonicalSize(m[1]));
  for (const [pattern, size] of SIZE_WORDS) if (pattern.test(t)) sizes.add(size);
  for (const m of t.matchAll(/\b(?:size|in|an?|sz)\s+(s|m|l)\b/g)) sizes.add(m[1].toUpperCase());
  if (/^\s*(s|m|l)\s*[.!?]*\s*$/.test(t)) sizes.add(t.trim()[0].toUpperCase());
  if (sizes.size) facts.sizes = [...sizes];
  const colours = COLOURS.filter(c => new RegExp(`\\b${c}\\b`).test(t));
  // "off white" also contains "white"; keep the specific one.
  const specific = colours.filter(c => !colours.some(o => o !== c && o.includes(c)));
  if (specific.length) facts.colours = specific;
  const garment = '(?:tshirt|hoodie|sweatshirt|trucker|joggers|cap|polo|tank|shorts)s?';
  const colourWord = `(?:${COLOURS.join('|')})`;
  const sizeWord = '(?:xxs|xs|s|m|l|xl|xxl|xxxl|[2-5]xl|small|medium|large)';
  // Explicit units allow bulk numbers; bare numbers stay small so "the 320 tee" is a weight, not 320 pieces.
  const unit = /\b(\d{1,4})\s*(?:x\b|pcs?\b|pieces?\b|units?\b)|\bx\s*(\d{1,3})\b/.exec(t);
  const bare = new RegExp(`\\b(\\d{1,2})\\s+(?:(?:${colourWord}|[a-z]+)\\s+)?${garment}\\b|\\b(\\d{1,2})\\s+(?:of\\s+)?(?:(?:the|them|those|it)\\b|${colourWord}\\b|(?:in\\s+)?(?:size\\s+)?${sizeWord}\\b)`).exec(t);
  const word = new RegExp(`\\b(one|two|three|four|five|six|seven|eight|nine|ten|dozen)\\s+(?:pieces?|pcs|of|${colourWord}|[a-z]+\\s+)?(?:\\s*${garment}|pieces?|in\\s+${sizeWord}|${sizeWord}\\b)`).exec(t);
  const quantity = Number(unit?.[1] || unit?.[2] || bare?.[1] || bare?.[2]) || NUMBER_WORDS[word?.[1]];
  if (quantity > 0 && quantity < 10000) facts.quantity = quantity;
  const budget = /(?:under|below|less than|not more than|max(?:imum)?|up to|budget(?: is| of)?|within)\s*(?:ghs|ghc|gh₵|gh|₵)?\s*(\d+(?:\.\d+)?)/.exec(t)
    || /(\d+(?:\.\d+)?)\s*(?:cedis|ghs|ghc)\s*(?:or less|max|budget)/.exec(t);
  if (budget) facts.budget = Number(budget[1]);
  const gsm = /\b(\d{3})\s*gsm\b/.exec(t);
  if (gsm) facts.gsm = Number(gsm[1]);
  const chest = /chest[^0-9]{0,20}(\d{2,3}(?:\.\d)?)\s*(cm|centimet\w*|inch\w*|in\b|")?/.exec(t)
    || /(\d{2,3}(?:\.\d)?)\s*(cm|inch\w*|in\b|")\s*(?:chest)/.exec(t);
  if (chest) {
    let inches = Number(chest[1]);
    if (/^c/.test(chest[2] || '') || inches > 60) inches = Math.round((inches / 2.54) * 10) / 10;
    if (inches >= 26 && inches <= 60) facts.chestInches = inches;
  }
  return facts;
}

// A plain size recommendation from the published chart. Between two sizes the
// website advises sizing up, so the larger one wins.
export function sizeAdvice(chestInches, sizeGuideUrl) {
  const c = Number(chestInches);
  if (!Number.isFinite(c)) return;
  const fits = SIZE_CHART.filter(([, lo, hi]) => c >= lo && c <= hi);
  const guide = sizeGuideUrl ? `\nFull size guide: ${sizeGuideUrl}` : '';
  if (c < SIZE_CHART[0][1]) return `With a ${c}-inch chest, XS (34–36 in) is our smallest size and should fit relaxed. Our tops have a boxy streetwear fit.${guide}`;
  if (!fits.length) return `A ${c}-inch chest is bigger than our XL (42–45 in chest). Tell me the item you like and I'll check if it comes bigger.${guide}`;
  const [size, lo, hi] = fits.at(-1);
  const between = fits.length > 1 ? ` You're between ${fits[0][0]} and ${size}, and we advise sizing up.` : '';
  return `With a ${c}-inch chest, go for ${size} (${lo}–${hi} in chest).${between} Our tops have a boxy streetwear fit and run true to size.${guide}`;
}

const sizeOrder = ['XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL', '4XL', '5XL'];
const sortSizes = list => [...list].sort((a, b) => (sizeOrder.indexOf(canonicalSize(a)) + 1 || 99) - (sizeOrder.indexOf(canonicalSize(b)) + 1 || 99));

// Product as the model and the fallbacks see it: price plus in-stock colours and sizes.
export function compactProduct(p) {
  const colours = {};
  for (const [colour, size, count] of p.stock || []) (colours[colour] ||= []).push(count == null ? size : `${size}(${count})`);
  for (const c of Object.keys(colours)) colours[c] = sortSizes(colours[c]).join(', ');
  return {
    name: String(p.name || '').trim(), slug: p.slug, price: p.price, inStock: colours,
    ...(p.badge ? { badge: p.badge } : {}), ...(p.fit ? { fit: p.fit } : {}), ...(p.material ? { material: p.material } : {}),
    ...(p.wholesale ? { wholesale: p.wholesale } : {}), ...(p.url ? { url: p.url } : {}),
  };
}

const hasVariant = (p, colour, size) => (p.stock || []).some(([c, s]) =>
  (!colour || normalize(c).includes(normalize(colour))) && (!size || canonicalSize(s) === canonicalSize(size)));

// Rank live products against what the shopper said now (weighted) and recently.
export function rankProducts(products = [], message = '', history = [], limit = 6) {
  return scoreProducts(products, message, history).slice(0, limit).map(([, p]) => p);
}

export function scoreProducts(products = [], message = '', history = []) {
  const recent = history.filter(m => m.role === 'user').slice(-2).map(m => m.content).join(' ');
  const now = tokens(message);
  const before = tokens(recent);
  const facts = extractFacts(message);
  // Every weight mentioned counts, so "230gsm and 320gsm" favours neither.
  const weights = [...normalize(message).matchAll(/\b(\d{3})\s*gsm\b/g)].map(m => m[1] + 'gsm');
  const scored = [];
  for (const p of products) {
    const name = normalize(p.name);
    const hay = normalize([p.name, p.category, p.badge, p.material, p.fit, p.slug].filter(Boolean).join(' '));
    let score = 0;
    for (const t of now) score += name.includes(t) ? 4 : hay.includes(t) ? 2 : 0;
    for (const t of before) score += name.includes(t) ? 1 : 0;
    if (weights.length) score += weights.some(w => name.replace(/\s/g, '').includes(w)) ? 6 : -2;
    if (!score) continue;
    for (const c of facts.colours || []) if (hasVariant(p, c)) score += 2;
    for (const s of facts.sizes || []) if (hasVariant(p, null, s)) score += 1;
    if (facts.budget && Number(p.price) > facts.budget) score -= 6;
    if (!(p.stock || []).length) score -= 3;
    scored.push([score, p]);
  }
  scored.sort((a, b) => b[0] - a[0] || Number(a[1].price) - Number(b[1].price));
  return scored.filter(([s]) => s > 0);
}

export function isBrowse(text) {
  return /\b(what (?:do you|have you|do u|u) (?:have|got|sell)|what(?:['’]s| is|s) (?:available|new|in stock)|show me|catalog(?:ue)?|collection|new arrivals?|latest|options|menu|price ?list|everything|all (?:items|products))\b/i.test(text);
}

const line = (p, i) => {
  const c = compactProduct(p);
  const colours = Object.keys(c.inStock);
  const sizes = sortSizes([...new Set((p.stock || []).map(([, s]) => canonicalSize(s)))]);
  const range = sizes.length > 2 ? `${sizes[0]} to ${sizes.at(-1)}` : sizes.join(', ');
  const detail = [colours.slice(0, 4).join(', ') + (colours.length > 4 ? ` +${colours.length - 4} more` : ''), range].filter(Boolean).join(' · ');
  return `${i + 1}. ${c.name}, GHS ${c.price}${detail ? ` (${detail})` : ''}`;
};

// "How much is the 320 tee?" needs no model when one product is clearly meant.
// Anything less certain (several matches, budgets, comparisons) goes to the AI.
export function priceAnswer(products = [], message = '', history = []) {
  if (!/\b(?:how much|hw much|price|prices|cost|costs|how many cedis)\b/i.test(message)) return;
  if (/\b(?:or|vs|versus|compare|cheaper|cheapest|discount|wholesale|bulk|delivery|deliver|shipping|fee)\b/i.test(message)) return;
  const facts = extractFacts(message);
  if (facts.budget || (facts.quantity && facts.quantity > 1)) return;
  const scored = scoreProducts(products.filter(p => Number.isFinite(Number(p.price))), message, history);
  if (!scored.length || (scored.length > 1 && scored[0][0] < scored[1][0] + 3)) return;
  const [, p] = scored[0];
  const name = String(p.name || '').trim();
  if (!(p.stock || []).length) return `The *${name}* is GHS ${p.price}, but it's sold out right now. Want me to suggest something similar?`;
  const colour = facts.colours?.[0];
  const size = facts.sizes?.[0];
  if (colour || size) {
    if (hasVariant(p, colour, size)) return `The *${name}* is *GHS ${p.price}*, and yes, we have it${colour ? ' in ' + colour : ''}${size ? ', size ' + size : ''}. How many would you like?`;
    return;
  }
  const colours = [...new Set(p.stock.map(([c]) => c))];
  const sizes = sortSizes([...new Set(p.stock.map(([, s]) => canonicalSize(s)))]);
  const range = sizes.length > 2 ? `${sizes[0]} to ${sizes.at(-1)}` : sizes.join(' and ');
  const shades = colours.length > 4 ? colours.slice(0, 4).join(', ') + ' and more' : colours.length > 1 ? colours.slice(0, -1).join(', ') + ' and ' + colours.at(-1) : colours[0];
  return `The *${name}* is *GHS ${p.price}*. We have it in ${shades.toLowerCase()}, ${range}. Which colour and size would you like?`;
}

// "What do you have?": everything in stock, from the live shelf. Exact, instant and free.
export function shelfReply(shelf, limit = 15) {
  if (!shelf || shelf.unavailable) return;
  const products = (shelf.products || []).filter(p => (p.stock || []).length && Number.isFinite(Number(p.price)));
  if (!products.length) return;
  const shown = products.slice(0, limit);
  return ['This is what we have now:', ...shown.map(line),
    ...(products.length > shown.length ? [`And ${products.length - shown.length} more. If you want something else, tell me and I’ll check.`] : []),
    'Which one do you like?'].join('\n');
}

// A complete, honest answer built only from the live shelf. Used when no model
// answers, and for plain browse questions where a model adds nothing.
export function catalogueReply(shelf, message = '', history = []) {
  if (!shelf || shelf.unavailable) return;
  const products = (shelf.products || []).filter(p => (p.stock || []).length && Number.isFinite(Number(p.price)));
  if (!products.length) return;
  const facts = extractFacts(message);
  let picks = rankProducts(products, message, history, 3);
  if (!picks.length && isBrowse(message)) picks = products.slice(0, 5);
  if (!picks.length) return;
  const colour = facts.colours?.[0];
  const size = facts.sizes?.[0];
  if (colour || size) {
    const exact = picks.filter(p => hasVariant(p, colour, size));
    const want = [colour, size && `size ${size}`].filter(Boolean).join(', ');
    if (exact.length) return [`Yes, we have ${exact.length > 1 ? 'these' : 'this'} in ${want}:`, ...exact.map(line), exact.length > 1 ? 'Which one would you like?' : 'How many would you like?'].join('\n');
    return [`We don't have ${want} right now. Here's what's in stock:`, ...picks.map(line), 'Would any of these work?'].join('\n');
  }
  return ['This is what we have now:', ...picks.map(line), 'Which one do you like?'].join('\n');
}

// Map a model's item to the exact live variant (case and size spelling tolerant).
export function matchItem(products = [], item) {
  if (!item || !Number.isSafeInteger(item.quantity) || item.quantity <= 0) return;
  const slug = String(item.productSlug || '').trim().toLowerCase();
  const p = products.find(x => String(x.slug || '').toLowerCase() === slug)
    || products.find(x => normalize(x.name) === normalize(item.productSlug));
  if (!p) return;
  const row = (p.stock || []).find(([c, s]) => normalize(c) === normalize(item.color) && canonicalSize(s) === canonicalSize(item.size));
  if (!row) return;
  return { productSlug: p.slug, productName: String(p.name || '').trim() || undefined, color: row[0], size: row[1], quantity: item.quantity };
}

// "2 black in L" right after we discussed one product means that product. Only
// returns a basket when the product is unambiguous and the variant is in stock.
export function inferItems(products = [], message = '', history = []) {
  const facts = extractFacts(message);
  const buying = /\b(?:i(?:'ll| will| would)?(?: like| love)? (?:want|take|buy|order|get|have)|i want|i need|give me|let me (?:get|have|take)|add|order|buy|i'?ll take|lemme get)\b/i.test(message);
  if (!buying && !(facts.quantity && (facts.sizes || facts.colours))) return;
  const named = scoreProducts(products, message, []);
  const lastBot = [...history].reverse().find(m => m.role === 'assistant')?.content || '';
  const scored = named.length ? named : scoreProducts(products, lastBot, history.filter(m => m.role === 'user').slice(-1));
  const fits = scored.slice(0, 4).filter(([, p]) => {
    const colours = [...new Set((p.stock || []).map(([c]) => c))];
    const sizes = [...new Set((p.stock || []).map(([, s]) => s))];
    const colour = facts.colours?.[0] || (colours.length === 1 ? colours[0] : undefined);
    const size = facts.sizes?.[0] || (sizes.length === 1 ? sizes[0] : undefined);
    return colour && size && hasVariant(p, colour, size);
  });
  // One fitting product, or one that clearly leads (the one we were just talking about).
  if (!fits.length || (fits.length > 1 && fits[0][0] < fits[1][0] + 3)) return;
  const p = fits[0][1];
  const colour = facts.colours?.[0] || p.stock[0][0];
  const size = facts.sizes?.[0] || p.stock[0][1];
  const row = p.stock.find(([c, s]) => normalize(c).includes(normalize(colour)) && canonicalSize(s) === canonicalSize(size));
  const quantity = facts.quantity || 1;
  if (!row || (row[2] != null && row[2] < quantity)) return;
  return [{ productSlug: p.slug, productName: String(p.name || '').trim() || undefined, color: row[0], size: row[1], quantity }];
}

const ALIASES = {
  answer: 'reply', respond: 'reply', response: 'reply', message: 'reply', send: 'reply', send_message: 'reply', final: 'reply',
  search_products: 'search', product_search: 'search', products: 'search', lookup: 'search', find: 'search', catalog: 'search', catalogue: 'search',
  delivery: 'info', delivery_info: 'info', store_info: 'info', policies: 'info',
  find_location: 'location', location_search: 'location', place: 'location',
  order_status: 'status', track: 'status', track_order: 'status', lookup_order: 'status',
  ask_owner: 'handoff', ask_team: 'handoff', escalate: 'handoff', human: 'handoff', handover: 'handoff', hand_off: 'handoff', ask_admin: 'handoff', transfer: 'handoff',
  recent_orders: 'orders', list_orders: 'orders', sales: 'summary', report: 'summary', dashboard: 'summary',
  update_status: 'set_status', order_update: 'set_status', restock: 'set_stock', update_stock: 'set_stock', stock_update: 'set_stock',
};

function balancedObject(text, start) {
  let depth = 0, quoted = false, escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (quoted) { if (escaped) escaped = false; else if (ch === '\\') escaped = true; else if (ch === '"') quoted = false; continue; }
    if (ch === '"') quoted = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return text.slice(start, i + 1);
  }
}

export function normalizeAction(value) {
  if (Array.isArray(value)) value = value.find(v => v && typeof v === 'object');
  if (!value || typeof value !== 'object') return null;
  const name = v => typeof v === 'string' ? v.toLowerCase().trim().replace(/[\s-]+/g, '_') : '';
  const explicit = name(value.action);
  // "type"/"tool" only count when they clearly name an action ({"type":"text"} does not).
  const hinted = [value.type, value.tool].map(name).map(n => ALIASES[n] || n).find(n => KNOWN_ACTIONS.has(n));
  let action = explicit ? ALIASES[explicit] || explicit : hinted || '';
  // A question for the owner with the question left in another field.
  if (/^ask_/.test(explicit) && !String(value.question || '').trim()) value = { ...value, question: String(value.query || value.reason || value.message || value.text || '') };
  const text = [value.reply, value.message, value.text, value.answer, value.content].find(v => typeof v === 'string' && v.trim());
  if (!action && text) action = 'reply';
  if (action === 'reply') return text ? { ...value, action, reply: text } : null;
  if (action === 'search') {
    const query = [value.query, value.q, value.keywords, value.search].find(v => typeof v === 'string') ?? '';
    return { ...value, action, query };
  }
  // Unknown names are kept so callers can refuse them explicitly (for example a
  // shopper's model asking to "confirm" an order) instead of silently retrying.
  if (action && /^[a-z_]{2,40}$/.test(action)) return { ...value, action };
  return null;
}

export const KNOWN_ACTIONS = new Set(['reply', 'search', 'status', 'info', 'location', 'preview', 'handoff', 'orders', 'summary', 'set_status', 'set_stock']);

// Strict JSON first, then fenced code, then the first balanced object inside prose.
export function parseAction(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  const candidates = [text];
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  if (fenced) candidates.push(fenced[1].trim());
  for (let i = text.indexOf('{'); i >= 0 && candidates.length < 6; i = text.indexOf('{', i + 1)) {
    const obj = balancedObject(text, i);
    if (obj) { candidates.push(obj); i += obj.length - 1; }
  }
  for (const candidate of candidates) {
    for (const version of [candidate, escapeControls(candidate)]) {
      try { const action = normalizeAction(JSON.parse(version)); if (action) return action; } catch { /* try the next */ }
    }
  }
  return null;
}

// Raw line breaks or tabs inside JSON strings are invalid, but weak models write them.
function escapeControls(text) {
  let out = '', quoted = false, escaped = false;
  for (const ch of text) {
    if (quoted && !escaped && ch < ' ') { out += ch === '\n' ? '\\n' : ch === '\t' ? '\\t' : ch === '\r' ? '\\r' : ''; continue; }
    if (quoted) { if (escaped) escaped = false; else if (ch === '\\') escaped = true; else if (ch === '"') quoted = false; }
    else if (ch === '"') quoted = true;
    out += ch;
  }
  return out;
}

// A plain sentence from a model that ignored the JSON format is still usable as
// a last resort, unless it is code, JSON, or meta commentary.
export function plainReply(raw) {
  const text = String(raw ?? '').trim().replace(/^```\w*\s*|\s*```$/g, '').replace(/\*{2}/g, '');
  if (!text || text.length > 1500 || /[{}]|^\s*(?:as an ai|i am an ai|here is|here's the json|json)/i.test(text)) return;
  return text.replace(/^(?:customer(?: reply)?|reply|answer|response)\s*:\s*/i, '').trim() || undefined;
}
