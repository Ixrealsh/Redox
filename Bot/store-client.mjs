export async function searchStore(config, query = '', offset = 0, shelf = false) {
  const url = new URL('/api/integrations/catalog', config.storeUrl);
  if (shelf) url.searchParams.set('shelf', '1');
  url.searchParams.set('query', query);
  url.searchParams.set('offset', String(offset));
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${config.storeSecret}` },
    signal: AbortSignal.timeout(18000), redirect: 'error', cache: 'no-store',
  });
  if (!response.ok) throw new Error('Live stock is temporarily unavailable. Try again shortly.');
  const data = await response.json();
  if (!Array.isArray(data.products) || typeof data.total !== 'number') throw new Error('Invalid store response');
  return data;
}


// One shelf download serves every chat for STORE_CACHE_SECONDS (default 60), and
// chats asking at the same moment share the same request. Stock is still checked
// again by the website when an order is priced, so a minute-old shelf is safe.
const shelves = new WeakMap();
export function liveShelf(config, search = searchStore, ttlMs = Number(process.env.STORE_CACHE_SECONDS ?? 60) * 1000) {
  if (!(ttlMs > 0)) return loadShelf(config, search);
  let byStore = shelves.get(search);
  if (!byStore) shelves.set(search, byStore = new Map());
  const hit = byStore.get(config.storeUrl);
  if (hit && Date.now() - hit.at < ttlMs) return hit.promise;
  const promise = loadShelf(config, search);
  byStore.set(config.storeUrl, { at: Date.now(), promise });
  promise.catch(() => { if (byStore.get(config.storeUrl)?.promise === promise) byStore.delete(config.storeUrl); });
  return promise;
}

// Small read-only lookups (delivery settings, place search) cached the same way.
const lookups = new Map();
export function cachedRequest(request, config, path, ttlMs = 5 * 60000) {
  const key = config.storeUrl + path;
  const hit = lookups.get(key);
  if (hit && hit.request === request && Date.now() - hit.at < ttlMs) return hit.promise;
  const promise = Promise.resolve().then(() => request(config, path));
  if (lookups.size > 300) lookups.delete(lookups.keys().next().value);
  lookups.set(key, { at: Date.now(), promise, request });
  promise.catch(() => { if (lookups.get(key)?.promise === promise) lookups.delete(key); });
  return promise;
}

async function loadShelf(config, search) {
  const products = [];
  let offset = 0;
  let total;
  do {
    const page = await search(config, '', offset, true);
    total = page.total;
    for (const product of page.products) {
      const { variants = [], description, care, ...details } = product;
      products.push({
        ...details,
        stock: variants.filter(v => v.available && v.quantity !== 0)
          .map(v => [v.color, v.size, v.quantity ?? null])
      });
    }
    if (!Number.isInteger(page.nextOffset) || page.nextOffset <= offset) break;
    offset = page.nextOffset;
  } while (offset < 40);
  return { products, total, complete: products.length === total };
}

// Direct answers for straightforward requests. Leave orders, comparisons,
// multiple quantities and other constraints to the assistant.
export function directOptions(message, shelf, history = []) {
  if (!shelf?.complete) return;
  const weight = message.match(/\b(\d{3})\s*gsm\b/i);
  // Only link a short variant question to a single weight in the last reply.
  const previous = history.at(-1);
  const priorWeights = previous?.role === 'assistant' ? previous.content.match(/\b\d{3}\s*gsm\b/gi) || [] : [];
  const target = weight?.[1] || (priorWeights.length === 1 ? priorWeights[0].slice(0,3) : '');
  const variantQuestion = message.toLowerCase().replace(/\b\d{3}\s*gsm\b/i, '').trim();
  const match = variantQuestion.match(/^(?:do you have |any |in )?([a-z]+)\s+(?:in |size )?(xxs|xs|s|m|l|xl|xxl|small|medium|large)\b(?: please)?[.?,! ]*(?:(?:do you have|can i get|any|have you got)\s+(\d{1,2}))?[?!. ]*$/);
  if (target && match) {
    const size = ({ small:'S',medium:'M',large:'L' })[match[2]] || match[2].toUpperCase();
    const items = shelf.products.filter(p => p.name.toLowerCase().replace(/\s/g,'').includes(target+'gsm') && /plain\s*t[- ]?shirt/i.test(p.name));
    if (items.length === 1) {
      const row = items[0].stock.find(([c,s]) => c.toLowerCase() === match[1] && s.toUpperCase() === size);
      const qty = Number(match[3] || 1);
      if (row && qty && (row[2] >= qty || (qty === 1 && row[2] == null))) {
        return 'Yes, we have ' + (match[3] ? 'all ' + qty : 'it') + ' in ' + match[1] + ', size ' + size + '.';
      }
      if (row && row[2] > 0 && row[2] < qty) return 'We have ' + row[2] + ' left in ' + match[1] + ', size ' + size + '. Would another colour work for the rest?';
    }
  }
  if (weight && /\b(?:stock|available|availability|have|got|price|how much)\b/i.test(message)) {
    const remaining = message.toLowerCase().replace(/\b\d{3}\s*gsm\b/, '')
      .replace(/\b(?:hello|hi|please|pls|can|i|you|do|we|have|got|your|check|stock|for|of|any|plain|t[- ]?shirts?|tees?|price|availability|the|in|is|it|this|still|available|how|much)\b/g, '');
    const found = shelf.products.filter(p => p.name.toLowerCase().replace(/\s/g,'').includes(weight[1]+'gsm') && /plain\s*t[- ]?shirt/i.test(p.name));
    if (!/[a-z0-9]/.test(remaining) && found.length === 1 && found[0].stock.length && Number.isFinite(found[0].price)) {
      const item = 'the ' + weight[1] + 'gsm plain tee';
      const price = 'GHS ' + found[0].price;
      if (/price|how much/i.test(message)) return 'The ' + weight[1] + 'gsm plain tee is ' + price + '.';
      return 'Yes, we have ' + item + ' for ' + price + '. What colour and size would you like?';
    }
  }
  if (!/\b(recommend|options|available|stock|do you have|show me)\b/i.test(message)) return;
  const query = message.toLowerCase().replace(/\b(?:t[- ]?shirts?|tees?)\b/g, 'tshirt');
  if (!/\btshirt\b/.test(query)) return;
  const size = query.match(/\b(xxs|xs|s|m|l|xl|xxl|[2-5]xl|small|medium|large)\b/)?.[1];
  const color = query.match(/\b(black|white|red|blue|green|yellow|grey|gray|brown|pink|orange|purple)\b/)?.[1];
  if (!size || !color) return;
  const budget = query.match(/(?:under|below|up to|max|budget|ghs|gh?)\s*(?:ghs|gh?)?\s*(\d+(?:\.\d+)?)/);
  const rest = query.replace(budget?.[0] || '___','').replace(size ? new RegExp('\\b'+size+'\\b') : /$/,'').replace(color,'')
    .replace(/\b(please|can|you|do|have|a|any|me|some|recommend|show|options|tshirt|size|in|for|are|is|what|which|available|stock|or|less|each|two|the|right|now|of)\b/g,'');
  if (/[a-z0-9]/i.test(rest)) return;
  const wanted = ({ small:'S',medium:'M',large:'L' })[size] || size.toUpperCase();
  const matches = [];
  for (const p of shelf.products) {
    if (!/\b(t[- ]?shirts?|tees?)\b/i.test(p.name) || !Number.isFinite(p.price)) continue;
    if (budget && (p.price > Number(budget[1]) || (/under|below/.test(budget[0]) && p.price === Number(budget[1])))) continue;
    const variant = p.stock.find(([c,s]) => c.toLowerCase() === color && s.toUpperCase() === wanted);
    if (variant && (!/\btwo\b/.test(query) || variant[2] >= 2)) matches.push(p);
  }
  if (!matches.length) return;
  matches.sort((a,b) => a.price - b.price);
  return ['Yes, we have these in '+color+', size '+wanted+':',
    ...matches.slice(0,3).map((p,i) => (i+1)+'. '+p.name.trim().toLowerCase().replace('tshirt', 'tee')+' - GHS '+p.price+' each'),
    matches.length > 1 ? 'Which one would you like?' : 'How many would you like?'].join('\n');
}
