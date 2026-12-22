// What the team tells the bot inside a customer's chat, on the phone or in the admin panel:
// "Payment received, you can create the order now", "send them the payment details". Read without
// any AI call, so the follow-up is instant, and only acted on when this chat has a WhatsApp order
// waiting for exactly that step.

const MONEY = '(?:payment|money|momo|mobile money|cash|transfer|amount|funds?|deposit)';
// "Received" the way people really type it, typos included.
const RECEIVED = '(?:received|recieved|recived|receved|reeived|reieved|receieved|recevied|recieve|receive|rcvd|recvd)';
const GOT = `(?:${RECEIVED}|confirmed|seen|reflected|landed|gotten|got|came in|come in|is in|has come|entered|dropped|arrived)`;
const PAID = [
  // "payment received", "money has come in", "momo is in", "the payment is confirmed"
  new RegExp(`\\b${MONEY}\\s+(?:has\\s+|have\\s+|is\\s+|was\\s+|just\\s+|now\\s+|already\\s+|been\\s+){0,3}${GOT}\\b`, 'i'),
  // "received the payment", "we've got the money", "seen ur momo"
  new RegExp(`\\b(?:${RECEIVED}|got|seen|confirmed)\\s+(?:the\\s+|your\\s+|ur\\s+|his\\s+|her\\s+|their\\s+|this\\s+)?${MONEY}\\b`, 'i'),
  // "you can create the order now", "create order", "create their order"
  /\bcreate\s+(?:the\s+|their\s+|his\s+|her\s+|this\s+|that\s+)?order\b/i,
  // A bare "Paid ✅", "Received, thanks" or "ok recieved" on its own.
  new RegExp(`^\\s*(?:ok(?:ay)?[,.!]?\\s*)?(?:paid|(?:payment|money|momo)\\s+(?:${RECEIVED}|confirmed)|${RECEIVED})(?:[,.!]?\\s*(?:with thanks|thanks?|thank you|boss|sis|bro|dear|chale|so much|very much|please|pls)){0,3}[\\s.!✅👍🙏]*$`, 'iu'),
];
// Not a confirmation: "not received yet", "once payment is received", "have you received…?"
const NOT_YET = /\b(?:not|n['’]t|never|yet to|no)\b(?:\s+\w+){0,3}\s+(?:received|recieved|recived|reeived|rcvd|seen|confirmed|reflected|arrived)\b|\bnot\s+yet\b|\b(?:once|when|after|if|until|till|as soon as|before)\b[^.!\n]{0,60}\b(?:payment|money|momo|paid|pay|received|transfer)\b/i;
const APPROVE = /\b(?:send\s+(?:(?:him|her|them|the\s+customer|the\s+client)\s+)?(?:the\s+)?(?:payment|momo|account|bank)\s+details|(?:the\s+)?order\s+(?:is\s+)?approved|approve\s+(?:the|this|his|her|their)\s+order|(?:go\s+ahead|proceed)\s+(?:and\s+)?(?:send|with)\s+(?:the\s+)?(?:payment|momo))\b/i;

/** How the money came, when the team says so ("received on MTN", "bank transfer received", "cash"). */
export function paymentHint(text) {
  const t = String(text || '');
  const network = /\bmtn\b/i.test(t) ? 'MTN' : /\b(?:telecel|vodafone|voda)\b/i.test(t) ? 'Telecel' : /\b(?:airteltigo|airtel|at money|tigo)\b/i.test(t) ? 'AT' : '';
  if (network) return { paymentMethod: 'MOMO', momoNetwork: network };
  if (/\bbank\b/i.test(t)) return { paymentMethod: 'BANK' };
  if (/\bcash\b/i.test(t) && !/\bmomo\b/i.test(t)) return { paymentMethod: 'CASH' };
  if (/\b(?:momo|mobile money)\b/i.test(t)) return { paymentMethod: 'MOMO' };
  return {};
}

/**
 * A team instruction in this message, or null: { kind: 'paid', ...paymentHint } when the money came
 * in and the order should be created, { kind: 'approve' } when the payment details should go out,
 * { kind: 'confirm' } for a bare "Confirmed" (the payment if one is awaited, else the go-ahead).
 */
export function staffInstruction(text) {
  const t = String(text || '').trim();
  if (!t || t.length > 400 || /\?\s*$/.test(t)) return null;
  if (PAID.some(p => p.test(t)) && !NOT_YET.test(t)) return { kind: 'paid', ...paymentHint(t) };
  if (APPROVE.test(t) && !NOT_YET.test(t)) return { kind: 'approve' };
  // A bare "Confirmed ✅": the payment when one is awaited, otherwise the go-ahead for the order.
  if (/^\s*(?:ok(?:ay)?[,.!]?\s*)?confirmed[\s.!✅👍🙏]*$/iu.test(t)) return { kind: 'confirm' };
  // "Approved", "go ahead": only ever the go-ahead (said to a customer, "go ahead" must never mean "paid").
  if (/^\s*(?:ok(?:ay)?[,.!]?\s*)?(?:approved|all good|go ahead)[\s.!✅👍🙏]*$/iu.test(t)) return { kind: 'approve' };
  return null;
}
