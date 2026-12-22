import assert from 'node:assert/strict';
import test from 'node:test';
import {
  approvalMessage,
  businessProblems,
  cleanBusiness,
  fillPaidMessage,
  paidMessageTemplate,
  paymentLines
} from '../src/lib/bot-messages.ts';
import { safeBotUrl, signBotCall } from '../src/lib/bot-signing.ts';
import { buildShopInsights } from '../src/lib/shop-insights.ts';
import { cleanBusiness as botCleanBusiness, paymentLines as botPaymentLines } from '../Bot/brain.mjs';
import { verifyAdminRequest } from '../Bot/admin-api.mjs';

const SECRET = 'x'.repeat(40);

test('the panel and the bot word payment details exactly the same way', () => {
  const cases = [
    { momoNetwork: 'MTN', momoNumber: '055 123 4567', momoName: 'Redox DesignX' },
    { momoNumber: '0551234567', momo2Network: 'Telecel', momo2Number: '020 123 4567', bankName: 'GCB Bank', bankAccountNumber: '1234567890', bankAccountName: 'Redox' },
    { bankName: 'GCB Bank', bankAccountNumber: '123' },
    { momoNumber: '12345', paymentNote: 'Use your name' },
    {}
  ];
  for (const raw of cases) {
    assert.deepEqual(paymentLines(cleanBusiness(raw)), botPaymentLines(botCleanBusiness(raw)));
    assert.deepEqual(cleanBusiness(raw), botCleanBusiness(raw));
  }
  assert.deepEqual(paymentLines(cases[0]), ['MTN Mobile Money: 055 123 4567 (Redox DesignX)']);
  assert.deepEqual(paymentLines(cases[2]), [], 'a too-short account number is never given out');
});

test('business facts keep known fields only and catch wrong numbers before saving', () => {
  assert.deepEqual(cleanBusiness({ momoNumber: '  0551234567 ', evil: 'x', hours: '' }), { momoNumber: '0551234567' });
  assert.deepEqual(cleanBusiness('{"about":"Streetwear"}'), { about: 'Streetwear' });
  assert.deepEqual(businessProblems({ momoNumber: '055 123 4567', contactPhone: '+233 24 000 0000' }), []);
  assert.match(businessProblems({ momoNumber: '12345' }).join(' '), /Mobile Money number/);
  assert.match(businessProblems({ bankAccountNumber: '1234567890' }).join(' '), /bank’s name/);
  assert.match(businessProblems({ momoNetwork: 'Vodafone' }).join(' '), /network/);
});

test('the go-ahead carries the order, the total and only the shop’s own payment details', () => {
  const order = { total: 250, deliveryFee: 30, fulfilment: 'delivery', items: [{ name: 'Plain Tee', color: 'Black', size: 'L', quantity: 2 }] };
  const message = approvalMessage({ momoNetwork: 'MTN', momoNumber: '055 123 4567', momoName: 'Redox' }, order);
  assert.match(message, /2 × Plain Tee \(Black, L\)/);
  assert.match(message, /Delivery: GHS 30/);
  assert.match(message, /Total to pay: \*GHS 250\*/);
  assert.match(message, /MTN Mobile Money: 055 123 4567 \(Redox\)/);
  assert.match(message, /send the screenshot/);
  assert.doesNotMatch(message, /null|undefined/);

  const pickup = approvalMessage({}, { ...order, fulfilment: 'pickup', deliveryFee: 0 });
  assert.match(pickup, /Store pickup \(free\)/);
  assert.match(pickup, /Our team will send you how to pay/);
  assert.doesNotMatch(pickup, /\d{3} \d{3} \d{4}/);
});

test('the paid message gets the order number and tracking link filled in', () => {
  const template = paidMessageTemplate('Ama Mensah', 'pickup');
  assert.match(template, /Thank you, Ama!/);
  assert.match(template, /ready to collect/);
  const message = fillPaidMessage(template, 'RD-140', 'https://shop.test/track-order?ref=RD-140');
  assert.match(message, /\*RD-140\*/);
  assert.match(message, /track-order\?ref=RD-140/);
  assert.doesNotMatch(message, /\{order\}|\{track\}/);
});

test('the website signs calls the way the bot checks them', () => {
  const body = JSON.stringify({ phone: '233551234567', text: 'Hi', action: 'send' });
  const time = Date.now();
  const headers = { 'x-redox-time': String(time), 'x-redox-signature': signBotCall(SECRET, time, body) };
  assert.equal(verifyAdminRequest(Buffer.from(body), headers, SECRET, { now: time }), '');
  assert.equal(verifyAdminRequest(Buffer.from(body.replace('Hi', 'Pay to 0200000000')), headers, SECRET, { now: time }), 'bad signature');
  assert.equal(verifyAdminRequest(Buffer.from(body), headers, 'y'.repeat(40), { now: time }), 'bad signature');
  assert.equal(verifyAdminRequest(Buffer.from(body), headers, SECRET, { now: time + 10 * 60000 }), 'expired');
});

test('the bot address must be https, or plain http on this computer', () => {
  assert.equal(safeBotUrl('https://bot.example.com/'), 'https://bot.example.com');
  assert.equal(safeBotUrl('http://localhost:8787'), 'http://localhost:8787');
  assert.equal(safeBotUrl('http://bot.example.com'), '');
  assert.equal(safeBotUrl('https://user:pass@bot.example.com'), '');
  assert.equal(safeBotUrl('javascript:alert(1)'), '');
  assert.equal(safeBotUrl('not a url'), '');
});

test('sales insights count pieces, merge colour spellings and measure pickups', () => {
  const insights = buildShopInsights([
    { price: 200, deliveryMethod: 'store-pickup', items: [{ productName: 'Plain Tee', color: 'black', size: 'l', quantity: 2 }] },
    { price: 100, deliveryMethod: 'relay', items: [{ productName: 'Plain  Tee', color: 'BLACK', size: 'M', quantity: 1 }, { productName: 'Hoodie', color: 'Grey', size: 'QTY', quantity: 1 }] },
    { price: 0, deliveryMethod: 'relay', items: [{ productName: 'Cap', color: 'Red', size: 'One Size', quantity: 0 }] }
  ]);
  assert.equal(insights.orders, 3);
  assert.deepEqual(insights.bestSellers[0], { name: 'Plain Tee', count: 3 });
  assert.deepEqual(insights.topColours[0], { name: 'Black', count: 3 });
  assert.deepEqual(insights.topSizes.map((s) => s.name), ['L', 'M']);
  assert.equal(insights.pickupShare, 0.33);
  assert.equal(insights.averageOrder, 100);
  assert.deepEqual(buildShopInsights([]).bestSellers, []);
});
