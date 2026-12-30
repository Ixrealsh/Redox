/**
 * Does the daily work in a real browser: the tours, packing, stock and sales,
 * on a phone screen and on a computer screen.
 *
 * Nothing here can reach a customer or the live shop: it starts its own
 * throwaway copy (tests/support/safe-dev.mjs), where Paystack and SMS are
 * stand-ins, and drives the Edge that comes with Windows. Nothing to install:
 *
 *   SAFE_START=build node tests/support/safe-dev.mjs   (once, after changing the site)
 *   node tests/browser/phone-payment.cjs
 */
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');

const ROOT = resolve(__dirname, '../..');
const PORT = 3113;
const ORIGIN = `http://localhost:${PORT}`;
const EDGE = [process.env.BROWSER_PATH, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find((path) => path && existsSync(path));
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const until = async (what, check, ms = 12000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(60)) { const found = await check(); if (found) return found; }
  throw new Error(`Waited too long for: ${what}`);
};

/** One browser window, driven over Edge's own debugging connection. */
async function openScreen(debugPort, { name, width, height, mobile }) {
  const { webSocketDebuggerUrl } = await (await fetch(`http://127.0.0.1:${debugPort}/json/version`)).json();
  const socket = new WebSocket(webSocketDebuggerUrl);
  await new Promise((done, fail) => { socket.onopen = done; socket.onerror = fail; });
  const waiting = new Map();
  const errors = [];
  const sent = [];
  let id = 0;
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.id) { const { done, fail } = waiting.get(message.id); waiting.delete(message.id); return message.error ? fail(new Error(message.error.message)) : done(message.result); }
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
    if (message.method === 'Network.requestWillBeSent' && message.params.request.url.endsWith('/api/admin/orders/create')) sent.push(JSON.parse(message.params.request.postData));
  };
  let sessionId;
  const send = (method, params = {}) => new Promise((done, fail) => { waiting.set(++id, { done, fail }); socket.send(JSON.stringify({ id, method, params, sessionId })); });
  // Its own cookies, so both screens can work side by side.
  const { browserContextId } = await send('Target.createBrowserContext');
  const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
  ({ sessionId } = await send('Target.attachToTarget', { targetId, flatten: true }));
  await Promise.all([send('Runtime.enable'), send('Network.enable'), send('Page.enable'), send('Emulation.setDeviceMetricsOverride', { width, height, mobile, deviceScaleFactor: 1 })]);

  const run = async (code) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression: `(() => { ${code} })()`, returnByValue: true, awaitPromise: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  /** The control a person would read as `label`, inside the open sheet when there is one. */
  const FIND = `const root = [...document.querySelectorAll('dialog[open]')].at(-1) ?? document;
    const nameOf = (e) => (e.getAttribute('aria-label') || (e.id && document.querySelector('label[for="' + e.id + '"]')?.innerText) || e.innerText || e.placeholder || '').replace(/\\s+/g, ' ').trim();
    const find = (label) => { const all = [...root.querySelectorAll('button, a, input, select, summary')].filter((e) => e.checkVisibility()); return all.find((e) => nameOf(e) === label) ?? all.find((e) => nameOf(e).startsWith(label)); };`;
  const see = (label) => run(`${FIND} const e = find(${JSON.stringify(label)}); return e ? { off: Boolean(e.disabled), on: e.getAttribute('aria-checked') ?? e.getAttribute('aria-pressed'), value: e.value } : null;`);
  /** A real click at the middle of the control, refused when something else covers it. */
  const click = async (label) => {
    const spot = await until(`“${label}” to be ready on ${name}`, () => run(`${FIND} const e = find(${JSON.stringify(label)}); if (!e || e.disabled) return null;
      e.scrollIntoView({ block: 'center', behavior: 'instant' }); const r = e.getBoundingClientRect(); const x = r.x + r.width / 2, y = r.y + r.height / 2;
      const top = document.elementFromPoint(x, y); return top && (e.contains(top) || top.contains(e)) ? { x, y } : null;`));
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...spot, button: 'left', clickCount: 1 });
    await sleep(120);
  };
  const type = async (label, text) => {
    await until(`the box “${label}” on ${name}`, () => run(`${FIND} const e = find(${JSON.stringify(label)}); if (!e) return false; e.scrollIntoView({ block: 'center', behavior: 'instant' }); e.focus(); e.select(); return document.activeElement === e;`));
    if (text) await send('Input.insertText', { text });
    else for (const kind of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type: kind, key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
    await sleep(60);
  };
  const choose = (label, value) => until(`“${value}” in ${label}`, () => run(`${FIND} const e = find(${JSON.stringify(label)}); const option = e && [...e.options].find((o) => o.text === ${JSON.stringify(value)}); if (!option) return false;
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(e, option.value); e.dispatchEvent(new Event('change', { bubbles: true })); return true;`));
  const text = () => run('return document.body?.innerText ?? ""');
  const reads = (words) => until(`“${words}” on ${name}`, async () => (await text()).includes(words));
  const fits = async (where) => {
    assert.deepEqual(await run('return [document.documentElement.scrollWidth <= document.documentElement.clientWidth, [...document.querySelectorAll("dialog[open]")].every((d) => d.scrollWidth <= d.clientWidth)]'), [true, true], `${where} fits the ${name} screen`);
    if (process.env.ORDER_SCREENSHOTS) writeFileSync(join(process.env.ORDER_SCREENSHOTS, `${name}-${where}.png`), Buffer.from((await send('Page.captureScreenshot')).data, 'base64'));
  };
  const goTo = async (path) => { await send('Page.navigate', { url: ORIGIN + path }); await until(`${path} to load`, () => run(`return location.pathname + location.search === ${JSON.stringify(path)} && document.readyState === 'complete'`)); };
  /** Notes when a print window is asked to print, instead of really doing it. */
  const watchPrints = () => run(`window.prints = 0; const open = window.open; window.open = (...asked) => { const page = open.apply(window, asked); if (page) page.print = () => { window.prints += 1; }; return page; };`);
  /** What came out of the last print window: how many slips, and on how many pages of paper. */
  const printed = async () => {
    await until(`the print on ${name}`, () => run('return window.prints > 0'));
    const window = (await send('Target.getTargets')).targetInfos.find((target) => target.openerId === targetId);
    const inside = (await send('Target.attachToTarget', { targetId: window.targetId, flatten: true })).sessionId;
    const there = (method, params) => new Promise((done, fail) => { waiting.set(++id, { done, fail }); socket.send(JSON.stringify({ id, method, params, sessionId: inside })); });
    const { result } = await there('Runtime.evaluate', { expression: "({ slips: document.querySelectorAll('.sheet').length, text: document.body.innerText })", returnByValue: true });
    const pdf = Buffer.from((await there('Page.printToPDF', { preferCSSPageSize: true, printBackground: true })).data, 'base64');
    if (process.env.ORDER_SCREENSHOTS) writeFileSync(join(process.env.ORDER_SCREENSHOTS, `${name}-slips-${result.value.slips}.pdf`), pdf);
    await send('Target.closeTarget', { targetId: window.targetId });
    await run('window.prints = 0;');
    return { ...result.value, pages: (pdf.toString('latin1').match(/\/Type\s*\/Page\b(?!s)/g) ?? []).length };
  };
  const shoot = async (where) => { if (process.env.ORDER_SCREENSHOTS) writeFileSync(join(process.env.ORDER_SCREENSHOTS, `${name}-${where}.png`), Buffer.from((await send('Page.captureScreenshot')).data, 'base64')); };
  return { shoot, watchPrints, printed, run, name, errors, sent, see, click, type, choose, text, reads, fits, goTo, close: () => socket.close() };
}

async function signIn(screen) {
  const { see, click, type } = screen;
  await screen.goTo('/admin/sign-in');
  await until('the sign-in form to wake up', async () => { await type('Email', 'owner@example.test'); await type('Password', 'safe-owner-2026'); return (await see('Password')).value === 'safe-owner-2026'; });
  await click('Sign in');
  await screen.reads('Orders today');
  // Someone new is shown around without asking.
  await screen.reads('1 of 5');
}

/** Follows the open tour to its end, and checks that every card can be read and never hides what it is about. */
async function follow(screen, page) {
  const titles = [];
  for (;;) {
    await sleep(450);
    const at = await screen.run(`const dialog = document.querySelector('dialog[open]'); if (!dialog) return null;
      const box = (e) => { const { left, top, right, bottom } = e.getBoundingClientRect(); return { left, top, right, bottom }; };
      const ring = box(dialog.querySelector('span')), card = box(dialog.querySelector('div'));
      const over = Math.max(0, Math.min(ring.right, card.right) - Math.max(ring.left, card.left)) * Math.max(0, Math.min(ring.bottom, card.bottom) - Math.max(ring.top, card.top));
      return { title: dialog.querySelector('h2').innerText, count: Number(dialog.innerText.match(/of (\\d+)/)[1]), hidden: over / ((ring.right - ring.left) * (ring.bottom - ring.top)), inside: [ring, card].every((e) => e.left >= 0 && e.top >= 0 && e.right <= innerWidth + 1 && e.bottom <= innerHeight + 1) };`);
    if (!at) return titles;
    assert.ok(at.inside, `${page}: “${at.title}” is on the ${screen.name} screen`);
    assert.ok(at.hidden < 0.5, `${page}: “${at.title}” hides what it is about on the ${screen.name} (${Math.round(at.hidden * 100)}%)`);
    titles.push(at.title);
    await screen.shoot(`tour-${page}-${titles.length}`);
    await screen.click(titles.length === at.count ? 'Got it' : 'Next');
    assert.ok(titles.length <= at.count, `${page}: the tour ends`);
  }
}

const PAGES = { home: ['/admin', 5], orders: ['/admin/orders?tab=pack', 3], packing: ['/admin/orders?tab=packing', 3], sale: ['/admin/orders/new', 3], products: ['/admin/products', 2], product: ['/admin/products/new', 4], chats: ['/admin/chats', 2], homepage: ['/admin/homepage', 2], delivery: ['/admin/delivery', 2], texts: ['/admin/texts', 3], team: ['/admin/team', 1], activity: ['/admin/activity', 1], report: ['/admin/report', 2], settings: ['/admin/settings', 3] };

/** "Show me how" on every page that has it. */
async function takeTours(screen) {
  const { click, run } = screen;
  assert.equal((await follow(screen, 'home')).length, PAGES.home[1]);
  assert.equal(await run("return fetch('/api/admin/me', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'tour', tour: 'all' }) }).then((r) => r.status)"), 200);
  const order = await run("return fetch('/api/admin/search?q=RD-').then((r) => r.json()).then(({ orders }) => orders[0].href)");
  const product = await run("return fetch('/api/admin/search?q=Sample').then((r) => r.json()).then(({ products }) => products[0].href)");
  const seen = [];
  for (const [key, [path, least]] of Object.entries({ ...PAGES, order: [order, 3], 'one-product': [product, 4] }).slice(1)) {
    await screen.goTo(path);
    await sleep(400);
    await click('Show me how');
    // Some pages bring their parts a moment later; the tour waits for them.
    await until(`the ${key} tour on ${screen.name}`, () => run("return Boolean(document.querySelector('dialog[open] h2'))"));
    assert.ok(!(await screen.text()).includes('Nothing to show here yet'), key);
    const titles = await follow(screen, key);
    assert.ok(titles.length >= least, `${key} on the ${screen.name}: only ${titles.join(', ')}`);
    seen.push(`${key} ${titles.length}`);
  }
  // They were all asked for by hand; none of them starts alone any more.
  await screen.goTo('/admin/orders');
  await sleep(1600);
  assert.equal(await run("return document.querySelector('dialog[open]')"), null);
  if (process.env.ORDER_SCREENSHOTS) console.log(screen.name, seen.join(' · '));
}

/** Packing from Home and from the list, stock from the list, and jobs from the search box. */
async function packAndCount(screen) {
  const { click, reads, fits, type, run, see } = screen;
  await screen.goTo('/admin');
  await screen.watchPrints();
  await fits('home');
  const first = await run("return document.querySelector('[data-tour=pack] [data-tour=quick]').getAttribute('aria-label')");
  const number = first.match(/RD-\d+/)[0];
  await click(first);
  const one = await screen.printed();
  assert.deepEqual([one.slips, one.pages], [1, 1]);
  assert.ok(one.text.includes(`#${number}`));
  await reads(`${number} is being packed.`);
  // The one in the message, not one in the list of what the team did.
  await run("return void [...document.querySelectorAll('button')].filter((button) => button.innerText.trim() === 'Undo').at(-1).click()");
  await reads(`${number} is back where it was`);
  await until('the order to be listed again', () => see(first));

  await screen.goTo('/admin/orders?tab=pack');
  await screen.watchPrints();
  await fits('to-pack');
  if (screen.name === 'computer') {
    const all = await run("return document.querySelector('[data-tour=print-all]').innerText.trim()");
    const count = Number(all.match(/\d+/)[0]);
    await click(all);
    await click('Print them');
    const many = await screen.printed();
    assert.deepEqual([many.slips, many.pages], [count, count], 'one slip on each piece of paper');
    await reads(`${count} orders are being packed.`);
    await reads('Everything is packed.');
  } else {
    // The search box: a job by its name, and an order's slip straight from the list.
    await click('Find anything');
    await reads('Quick jobs\nNew sale\nPrint slips to pack');
    await fits('find');
    await type('Find anything', 'print');
    await until('the job', () => see('Print slips to pack'));
    await type('Find anything', `print ${number}`);
    await until('the order', () => see(first));
    await fits('find-order');
    await click('Close');
  }

  await screen.goTo('/admin/products');
  await fits('products');
  const left = screen.name === 'phone' ? '41' : '42';
  await click('Change the stock of Sample Heavy Tee');
  const size = await run("return document.querySelector('dialog[open] input').getAttribute('aria-label')");
  await type(size, String(Number(left) - 1));
  await click(size.replace('How many', 'One more'));
  await fits('stock');
  await click('Save');
  await reads('Sample Heavy Tee: stock saved');
  await sleep(500);
  await click('Change the stock of Sample Heavy Tee');
  await until('the new number', () => run(`return [...document.querySelectorAll('dialog[open] input')].some((box) => box.value === '${left}') || void document.querySelectorAll('dialog[open] [role=radio]').forEach((chip) => chip.click())`));
}

async function takeSales(screen) {
  const { see, click, type, reads, fits, sent } = screen;
  await screen.goTo('/admin/orders/new');

  const addItem = async () => { await click('Sample Cap'); await click('Add'); await click('Done, 1 item'); };
  assert.equal((await see('Tap a product to start')).off, true, 'an empty basket cannot go on');
  await addItem();
  await fits('basket');
  await click('Next');
  assert.equal((await see('Collect in person')).on, 'true', 'someone at the counter takes it with them');
  await fits('customer');
  await click('Outside Accra');
  assert.equal(await see('Next'), null, 'a delivery needs the full details');
  await click('Collect in person');
  await type('Phone', '0240000000');
  await click('Next');
  assert.equal(sent.length, 0, 'nothing is saved before the last step');
  assert.equal((await see('Choose how they pay')).off, true);

  // Asking for MoMo: only for exactly what the customer agreed to.
  await click('Ask for MoMo');
  assert.equal((await see('Tick that they agreed')).off, true, 'they must agree first');
  await click('They agreed to pay');
  assert.equal((await see('Send the request')).off, false, 'an email is not needed');
  await click('Back');
  await click('Back');
  await click('Printing, discount or note');
  await type('Discount', '10');
  await click('Next');
  await click('Next');
  const price = (await screen.text()).match(/They agreed to pay GH₵([\d.,]+)/)?.[1];
  assert.equal((await see('They agreed to pay')).on, 'false', 'a new total needs a new yes');
  await click('They agreed to pay');
  await click('Telecel');
  assert.equal((await see('They agreed to pay')).on, 'false', 'another network needs a new yes');
  await click('They agreed to pay');
  await type('Their MoMo number', '0200000000');
  assert.equal((await see('They agreed to pay')).on, 'false', 'another number needs a new yes');
  assert.equal((await see('Tick that they agreed')).off, true);
  await click('They agreed to pay');
  await fits('momo');
  await click('Send the request');
  await reads('Approve it on your phone.');
  await reads('Request sent');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].customerEmail, '');
  assert.equal(sent[0].paymentMethod, 'MOMO');
  assert.equal(sent[0].paidNow, false);
  assert.deepEqual(sent[0].phonePayment, { provider: 'vod', expectedTotal: Number(price), customerConsented: true });
  await fits('request-sent');

  // The next customer starts clean.
  await click('Another sale');
  assert.equal((await see('Tap a product to start')).off, true);
  await addItem();
  await click('Next');
  assert.equal((await see('Phone')).value, '', 'the last customer is gone');
  await click('Next');
  await click('Paid already');
  await click('MoMo');
  await click('Back');
  await click('Next');
  assert.equal((await see('MoMo')).on, 'true', 'going back keeps the answers');
  await click('Save the sale');
  await reads('Sale saved');
  assert.equal(sent.length, 2);
  assert.equal(sent[1].paidNow, true);
  assert.equal(sent[1].paymentMethod, 'MOMO');
  assert.equal(sent[1].phonePayment, undefined);
  assert.notEqual(sent[1].clientRequestId, sent[0].clientRequestId);

  // Printing on top, sent out of Accra, paid later.
  await click('Another sale');
  await addItem();
  await click('Printing, discount or note');
  await click('+ Printing');
  assert.equal((await see('Finish the extra charge')).off, true, 'half an extra charge stops it');
  await type('How much, in cedis', '20');
  await click('Next');
  await click('Outside Accra');
  await screen.choose('Recipient’s region', 'Ashanti Region');
  await type('Town', 'Kumasi');
  await type('Name', 'Ama Example');
  await type('Phone', '0240000000');
  await click('Next');
  await reads('Kumasi');
  await click('Back');
  assert.equal((await see('Town')).value, 'Kumasi');
  await click('Next');
  await click('Pays later');
  await fits('delivery');
  // The last step has a tour of its own.
  await click('Show me how');
  assert.deepEqual(await follow(screen, 'sale-pay'), ['How do they pay?', 'Then save it']);
  await click('Save the sale');
  await reads('Not paid yet');
  await screen.watchPrints();
  await click('Print slip');
  assert.equal((await screen.printed()).slips, 1);
  assert.equal(sent.length, 3);
  assert.equal(sent[2].paymentMethod, 'COD');
  assert.deepEqual(sent[2].extras, [{ label: 'Printing', amount: 20 }]);
  assert.equal(sent[2].deliveryMode, 'outside-accra');
  assert.equal(sent[2].expectedDeliveryFee, 10);
  assert.equal(sent[2].phonePayment, undefined);

  // The same phone number again: the name is there with one tap, and only when someone taps.
  await click('Another sale');
  await addItem();
  await click('Next');
  await type('Phone', '0240000000');
  await reads('Ama Example bought');
  assert.equal((await see('Name')).value, '');
  await fits('known-customer');
  await click('Use this name');
  assert.equal((await see('Name')).value, 'Ama Example');
}

(async () => {
  assert.ok(EDGE, 'Edge was not found: set BROWSER_PATH to a Chromium browser');
  assert.ok(existsSync(join(ROOT, '.next/BUILD_ID')), 'Build first: SAFE_START=build node tests/support/safe-dev.mjs');
  const profile = mkdtempSync(join(tmpdir(), 'redox-browser-'));
  const site = spawn(process.execPath, ['tests/support/safe-dev.mjs', String(PORT)], { cwd: ROOT, env: { ...process.env, SAFE_START: 'built', SAFE_PRODUCTS: 'test' }, stdio: 'ignore' });
  const edge = spawn(EDGE, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--disable-gpu', 'about:blank'], { stdio: 'ignore' });
  try {
    const portFile = join(profile, 'DevToolsActivePort');
    const debugPort = await until('Edge to start', () => existsSync(portFile) && readFileSync(portFile, 'utf8').split('\n')[0]);
    await until('the test shop to start', () => fetch(`${ORIGIN}/admin/sign-in`).then((response) => response.ok, () => false), 40000);
    const screens = await Promise.all([{ name: 'phone', width: 390, height: 844, mobile: true }, { name: 'computer', width: 1280, height: 900, mobile: false }].map((size) => openScreen(debugPort, size)));
    await Promise.all(screens.map(signIn));
    await Promise.all(screens.map(takeTours));
    // One after the other: they pack the same orders.
    for (const screen of screens) await packAndCount(screen);
    await Promise.all(screens.map(takeSales));
    for (const screen of screens) { assert.deepEqual(screen.errors, [], `no errors on the ${screen.name}`); screen.close(); }
    console.log('PASS: every tour, one-tap slips, all slips at once, stock, search, known customers, basket, customer, delivery, extras, discount, MoMo agreement, paid and unpaid sales, on a phone and on a computer.');
  } finally {
    edge.kill();
    site.kill();
    await sleep(600);
    try { rmSync(profile, { recursive: true, force: true }); } catch { /* Windows may hold it a moment longer; it is in the temp folder. */ }
  }
})().then(() => process.exit(0), (error) => { console.error(error); process.exit(1); });
