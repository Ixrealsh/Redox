// When a signed location token expires. 0 if it cannot be read (then it is left alone).
export function tokenExpires(token) {
  try { return Number(JSON.parse(Buffer.from(String(token).split('.')[0], 'base64url').toString('utf8')).expires) || 0; }
  catch { return 0; }
}

// The website signs a confirmed delivery place for 24 hours only. A draft kept
// past that would fail every preview. Re-sign exactly the same place (town,
// region, delivery type and listed place); the customer already confirmed it.
// Returns null when that place is no longer offered.
export async function freshLocation(location, request, config, now = Date.now()) {
  const expires = tokenExpires(location?.token);
  if (!expires || expires > now + 120000) return location;
  const query = '/api/integrations/locations?query=' + encodeURIComponent(location.town) + '&region=' + encodeURIComponent(location.region || '');
  const { locations = [] } = await request(config, query);
  // Same town and region; prefer the identical delivery option. If the store now serves the town another way
  // (for example it was added to the store's own delivery list), one clear match is still the same place: the
  // preview prices it fresh before anyone confirms. Several different options means asking again.
  const town = l => String(l.town || '').trim().toLowerCase();
  const sameTown = locations.filter(l => town(l) === town(location) && (l.region || '') === (location.region || ''));
  const same = sameTown.find(l => l.deliveryMode === location.deliveryMode && (l.deliveryLocationId ?? null) === (location.deliveryLocationId ?? null)
    && (l.relayArea ?? null) === (location.relayArea ?? null)) || (sameTown.length === 1 ? sameTown[0] : null);
  return same?.token ? { ...same, confirmed: location.confirmed } : null;
}

// Keep the landmark out of town searches and preserve its spelling for review.
export function communityAddress(text) {
  const line = text.trim().replace(/^(?:yh|yeah|yep|yes|okay|ok)[,\s]+/i, '')
    .replace(/^(?:deliver(?:y)? to|location:|\/location)\s+/i, '');
  const match = /^([\p{L}.'-]+(?: [\p{L}.'-]+){0,2})[ ,]+(?:community|comm|com)[ .-]*(\d{1,3}[a-z]?)(?:[ ,\-]+([\p{L}\d][\p{L}\d .,'/-]{0,65}))?$/iu.exec(line);
  if (!match || /^(?:how|what|can|do|is|from|where|price|cost)\b/i.test(match[1])) return;
  const area = 'Community ' + match[2];
  return { query: match[1] + ' ' + area, area, landmark: match[3] || '' };
}

// Only interpret delivery details inside the thread whose town was confirmed.
export function deliveryDetails(message, location, draft = {}) {
  const text = message.replace(/\[[^\]\n]{1,45}\d:\d\d[^\]\n]*\]\s*[^:\n]{1,80}:\s*/g, '\n').trim();
  const lines = text.split(/\n|(?=\b(?:name|phone|number|location|address|station|landmark)\s*:)/i)
    .map(line => line.trim()).filter(Boolean);
  const changes = {};
  const town = location.town.toLowerCase();
  for (const line of lines) {
    if (changes.shippingAddress && /^(?:just set it|let(?:'s)? proceed|please proceed|delivery fee (?:will|would) be paid manually)\b/i.test(line)
        && !/\b(?:change|instead|discount|add|remove|cancel|free|exclude|without)\b|\d/i.test(line)) continue;
    const [, label, value] = /^(name|phone|number|station|address|location|landmark)\s*:\s*(.+)$/i.exec(line) || [];
    const key = label?.toLowerCase();
    if (key === 'name' && /^[\p{L} .'-]{2,80}$/u.test(value)) {
      changes.customerName = value;
      continue;
    }
    const number = (value || line).replace(/[\s()-]/g, '');
    if ((!key || key === 'phone' || key === 'number') && /^(?:0|\+?233)\d{9}$/.test(number)) {
      changes.customerPhone = '0' + number.slice(-9);
      continue;
    }
    if (!key && draft.shippingAddress && !draft.customerName && /^[\p{Lu}][\p{L}.'-]+(?: [\p{Lu}][\p{L}.'-]+){1,4}$/u.test(line)
        && !line.toLowerCase().startsWith(town) && !/^(?:just|please|i|what|which|can|how|do|where|is|let|add|change|check|send|new|make|use|order|yes|no)\b/i.test(line)) {
      changes.customerName = line;
      continue;
    }
    if (key && !['location','station','address','landmark'].includes(key)) return;
    let address = value || line;
    const local = address.toLowerCase().startsWith(town + ' ') || address.toLowerCase().startsWith(town + ',');
    if (local) address = address.slice(town.length).replace(/^[,\s]+/, '');
    if (!local && (key === 'location' || (!key && (draft.shippingAddress || /^(?:#?rd-\d+|\d+)$|\b(?:stock|shirts?|sizes?|price|available|gsm|xl|order|delivery|pickup|want|need)\b/i.test(line))))) return;
    if (!/^[\p{L}\d][\p{L}\d .,'/-]{1,100}$/u.test(address) || address.toLowerCase() === town ||
        /^(?:yes|no|ok|okay|thanks|please|just|set|use|change|instead|new|order|status|paid|payment|pickup|delivery|cash|bank|momo|mtn|telecel|at|how|what|where|which|do|is|can|i|we|send|check|rd-)\b/i.test(address)) return;
    if (key === 'station' && !/\bstation$/i.test(address)) address += ' station';
    const previous = changes.shippingAddress || draft.shippingAddress;
    if (previous?.toLowerCase() === address.toLowerCase() + ' station') address = previous;
    if (changes.shippingAddress && changes.shippingAddress !== address) return;
    changes.shippingAddress = address;
  }
  if (Object.keys(changes).length) return changes;
}

// Match a copied draft only against the current customer. Prices and payment
// statements in pasted text must never become store inputs.
export function correctedAddress(text, draft) {
  if (!draft?.customerName || !draft.customerPhone) return;
  const flat = text.replace(/\s+/g, ' ');
  const marker = draft.customerName + ' · ' + draft.customerPhone + ' ';
  const index = flat.toLowerCase().indexOf(marker.toLowerCase());
  if (index < 0) return;
  const tail = flat.slice(index + marker.length);
  const match = /^([\p{L} .'-]{2,60}), (.{2,100}?), ([\p{L} '-]{2,35}?) (?=\d{3}\s*gsm|[a-z][a-z -]*\d{3}\s*gsm|Total:|GHS |Payment pending)/iu.exec(tail);
  if (!match) return;
  const [,town,address,region] = match;
  return {town, address, region, separateDelivery:/\bdelivery separate\b/i.test(tail)};
}

export function separateFee(text) {
  return text === '/separate' || (/\b(delivery|shipping|station fee)\b/i.test(text)
    && !/\?|^(can|could|how|what|why|is|do)\b|\b(don't|do not|never)\b/i.test(text)
    && /\b(?:remove (?:it|(?:the )?(?:delivery|shipping|fee))|(?:pay|paid|payed|collect|settle) (?:(?:it|for delivery|(?:the )?(?:delivery|shipping)(?: fee)?) )?(?:separately|manually|later)|delivery separate)\b/i.test(text));
}

export async function deliveryStep(session, text, request, config) {
  const location = session.selectedLocation;
  if (!location?.confirmed) return;
  const draft = session.draft ||= {};
  const feeChange = text === '/included' || separateFee(text);
  const method = /^(cash|bank(?: transfer)?|momo|mobile money|(?:momo )?(?:mtn|telecel|at)(?: momo)?)$/i.exec(text);
  if (feeChange) {
    if (location.deliveryMode !== 'outside-accra') return { reply: 'Separate payment is only available for station delivery.' };
    const details = deliveryDetails(text, location, draft);
    if (details && /\b(name|number|phone|station|location)\s*:/i.test(text)) Object.assign(draft, details);
    draft.separateDelivery = text !== '/included';
  } else if (/\b(?:payment (?:is )?(?:made|done|received)|(?:has |have )?paid (?:now|already)|create (?:the |this )?order)\b/i.test(text) && draft.items?.length) {
    return { reply: 'How was it paid? Send cash, bank transfer or MoMo with the network.' };
  } else if (/\b(?:pay|paid|payed|payment)\s+later\b/i.test(text) && !text.includes('?') && !/\b(?:name|number|station|location)\s*:/i.test(text)) {
    delete draft.paymentMethod;
    delete draft.momoNetwork;
    session.payLater = true;
  } else if (method) {
    delete session.payLater;
    if (/^(momo|mobile money)$/i.test(text)) return { reply: 'Which network, MTN, Telecel or AT?' };
    const network = ['MTN','Telecel','AT'].find(n => text.toLowerCase().split(' ').includes(n.toLowerCase()));
    draft.paymentMethod = network ? 'MOMO' : text.split(' ')[0].toUpperCase();
    draft.momoNetwork = network;
  } else if (text !== '/draft' && !(draft.items?.length && /^(?:(?:let|please|just|lets|let's) )?(?:create|prepare|review|show|set) (?:the |this |my )?(?:order|draft|it)(?: asap)?[.!]*$/i.test(text))) {
    const details = deliveryDetails(text, location, draft);
    if (!details) return;
    Object.assign(draft, details);
  }
  const { customerName, customerPhone, shippingAddress, items, paymentMethod } = draft;
  const lines = [
    [customerName, customerPhone].filter(Boolean).join(' · '),
    [location.town, shippingAddress, location.region].filter(Boolean).join(', ')
  ];
  if (customerName && customerPhone && shippingAddress && items?.length) {
    const place = await freshLocation(location, request, config);
    if (!place) {
      delete session.selectedLocation;
      return { reply: `The saved delivery place (${location.town}) has expired and is no longer offered. Send /location ${location.town} to choose it again.` };
    }
    session.selectedLocation = place;
    // The store requires a method even for pricing. Never persist or expose
    // a payment token for a price-only lookup.
    const { separateDelivery = false, ...order } = draft;
    const preview = await request(config, '/api/integrations/orders', {
      action: 'preview', locationToken: place.token, locationConfirmed: true, separateDelivery,
      order: { ...order, paymentMethod: paymentMethod || 'CASH', deliveryMode: place.deliveryMode, shippingCity: place.region }
    });
    if (separateDelivery && (!preview.separateDelivery || preview.deliveryFee !== 0)) {
      return { reply: 'The store still includes delivery. Refresh the store integration and send /draft.' };
    }
    if (paymentMethod) return { preview };
    const groups = new Map();
    for (const item of preview.items) {
      const label = item.productName + ' ' + item.size;
      if (!groups.has(label)) groups.set(label, []);
      groups.get(label).push(item.color + ' ×' + item.quantity);
    }
    for (const [name, colors] of groups) lines.push(name + ' — ' + colors.join(', '));
    if (separateDelivery) lines.push('Total: GHS ' + preview.total, 'Delivery separate. We’ll call you.');
    else lines.push('GHS ' + preview.subtotal + ' + ' + preview.deliveryFee + ' delivery = GHS ' + preview.total);
  } else {
    for (const i of items || []) lines.push(i.quantity + ' × ' + i.productSlug + ' · ' + i.color + ' ' + i.size);
  }
  let question;
  if (!shippingAddress) question = 'Which street, landmark or station should we use?';
  else if (!customerName || !customerPhone) question = 'Please send your ' + [!customerName && 'name', !customerPhone && 'phone number'].filter(Boolean).join(' and ') + '.';
  else if (session.payLater) question = 'Payment pending. Is this correct?';
  else if (!paymentMethod) question = 'Cash, bank transfer or MoMo? For MoMo, include the network.';
  else return;
  return { reply: lines.filter(Boolean).join('\n') + '\n' + question };
}
