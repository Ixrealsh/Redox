// Local UI test. All API requests are intercepted; no database or payment is used.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright');

(async () => {
  const origin = 'http://localhost:3108';
  const browser = await chromium.launch({ headless: true, channel: 'msedge' });
  try {
    const context = await browser.newContext({ viewport: process.env.MOBILE_TEST ? { width: 390, height: 844 } : { width: 1280, height: 900 } });
    const issued = Math.floor(Date.now() / 1000);
    const signature = crypto.createHmac('sha256', 'local-phone-browser-fixture-secret')
      .update(`v1:admin@example.com:${issued}`).digest('hex');
    await context.addCookies([{ name: 'admin_session', value: `v1.${issued}.${signature}`, url: origin }]);
    const page = await context.newPage();
    page.setDefaultTimeout(7500);
    const dialog = page.getByRole('dialog');
    const button = name => dialog.getByRole('button', { name });
    const next = () => button(/^Next/i).click();
    const back = () => button(/Back/i).click();
    const snapshot = async name => {
      assert.equal(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth), true, name);
      if (process.env.ORDER_SCREENSHOTS) {
        const path = require('node:path').join(process.env.ORDER_SCREENSHOTS, (process.env.MOBILE_TEST ? 'mobile-' : 'desktop-') + name + '.png');
        await dialog.screenshot({ path });
      }
    };
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const product = { id: 'test-tee', slug: 'test-tee', name: 'Payment Test Tee', price: 100,
      image: '/assets/icons/redoxlogo.png', images: [], category: 'tees', collectionSlug: '', description: '', visibility: 'visible',
      variants: [{ id: 'black-m', color: 'Black', colorHex: '#000', size: 'M', inventory: 20, stockStatus: 'in_stock' }] };
    const submissions = [];
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (!url.pathname.startsWith('/api/')) return route.continue();
      let response = { success: true };
      if (url.pathname === '/api/admin/products') response = { success: true, products: [product] };
      if (url.pathname === '/api/admin/orders') response = { success: true, orders: [] };
      if (url.pathname === '/api/admin/drops') response = { success: true, drops: [] };
      if (url.pathname === '/api/admin/collections') response = { success: true, collections: [] };
      if (url.pathname === '/api/admin/lookbooks') response = { success: true, lookbooks: [] };
      if (url.pathname === '/api/admin/orders/create') {
        const body = route.request().postDataJSON(); submissions.push(body);
        response = { success: true, duplicate: false, smsSent: false, paymentMessage: body.phonePayment ? 'Approve the request on the customer phone.' : undefined,
          order: { ...body, id: 123, source: 'admin', price: body.phonePayment?.expectedTotal ?? 100, totalQuantity: 1,
            paymentReference: body.phonePayment ? 'RDX-IP-browser-fixture' : undefined,
            paymentMethod: body.phonePayment ? 'PAYSTACK' : body.paymentMethod,
            paymentStatus: body.paidNow ? 'paid' : 'unpaid', status: body.phonePayment ? 'Awaiting Payment' : 'Pending',
            smsDeferred: true, createdAt: new Date().toISOString() } };
      }
      return route.fulfill({ json: response });
    });
    await page.goto(`${origin}/admin`, { timeout: 45000 });
    await page.getByRole('button', { name: 'Initialize & Seed Database Now', exact: true }).click();
    await page.getByRole('button', { name: /^Orders/ }).first().click();
    await page.getByRole('button', { name: /New order/i }).first().click();
    assert.equal(await button(/^Next/).isDisabled(), true);
    const addItem = async () => {
      await button(/Payment Test Tee/i).click();
      await button(/Add size M/).click();
    };
    await addItem();
    await snapshot('basket');
    await next();
    assert.equal(await dialog.getByRole('radio', { name: /Collect in person/ }).getAttribute('aria-checked'), 'true');
    await snapshot('customer');
    await dialog.getByRole('radio', { name: /Outside Accra/ }).click();
    assert.equal(await button(/^Next/).isDisabled(), true, 'delivery requires full details');
    await dialog.getByRole('radio', { name: /Collect in person/ }).click();
    await page.getByPlaceholder('024 XXX XXXX').fill('0240000000');
    await next();
    assert.equal(submissions.length, 0);
    await snapshot('payment');
    await button(/Ask for MoMo/).click();
    const submit = button(/Create & request MoMo/);
    assert.equal(await submit.isDisabled(), true, 'consent is mandatory');
    const consent = page.getByRole('checkbox', { name: /Customer agrees to pay/ });
    await consent.check();
    assert.equal(await submit.isEnabled(), true, 'email is optional');
    await button(/Edit items/).click();
    await dialog.getByText(/Extras, discount/).click();
    const discount = dialog.getByLabel(/^Discount$/i);
    await discount.fill('10');
    await next();
    await next();
    assert.match(await consent.locator('..').innerText(), /90.00/);
    assert.equal(await consent.isChecked(), false, 'changing total invalidates consent');
    await consent.check();
    await page.getByRole('combobox', { name: 'Customer network' }).selectOption('vod');
    assert.equal(await consent.isChecked(), false, 'changing network invalidates consent');
    assert.equal(await submit.isDisabled(), true);
    await consent.check();
    await page.getByPlaceholder('024 XXX XXXX').fill('0200000000');
    assert.equal(await consent.isChecked(), false, 'changing number invalidates consent');
    await consent.check();
    await snapshot('momo');
    await submit.click();
    await page.getByText('Approve the request on the customer phone.', { exact: true }).waitFor();
    assert.equal(submissions.length, 1);
    assert.equal(submissions[0].customerEmail, '');
    assert.equal(submissions[0].paymentMethod, 'MOMO');
    assert.equal(submissions[0].paidNow, false);
    assert.deepEqual(submissions[0].phonePayment, { provider: 'vod', expectedTotal: 90, customerConsented: true });
    await snapshot('receipt');
    await button(/New order/i).click();
    assert.equal(await button(/^Next/).isDisabled(), true);
    await addItem();
    await next();
    assert.equal(await page.getByPlaceholder('024 XXX XXXX').inputValue(), '');
    await next();
    await button(/Paid already/).click();
    await button(/MoMo received/).click();
    await back();
    await next();
    assert.equal(await button(/MoMo received/).getAttribute('aria-pressed'), 'true');
    await button(/Save paid order/).click();
    await page.getByText('#RD-123', { exact: true }).waitFor();
    assert.equal(submissions.length, 2);
    assert.equal(submissions[1].paidNow, true);
    assert.equal(submissions[1].paymentMethod, 'MOMO');
    assert.equal(submissions[1].phonePayment, undefined);
    assert.notEqual(submissions[1].clientRequestId, submissions[0].clientRequestId);
    await button(/New order/i).click();
    await addItem();
    await dialog.getByText(/Extras, discount/).click();
    await button(/Printing/).click();
    assert.equal(await button(/^Next/).isDisabled(), true, 'an incomplete extra blocks progress');
    await dialog.getByLabel('Amount', { exact: true }).fill('20');
    await next();
    await dialog.getByRole('radio', { name: /Outside Accra/ }).click();
    await dialog.getByLabel(/Recipient’s region/).selectOption('Ashanti');
    await dialog.getByLabel('Town', { exact: true }).fill('Kumasi');
    await dialog.getByPlaceholder('Full name').fill('Ama Example');
    await dialog.getByPlaceholder('024 XXX XXXX').fill('0240000000');
    await next();
    await dialog.getByText('Kumasi, Ashanti').waitFor();
    await button(/Edit customer/).click();
    assert.equal(await dialog.getByLabel('Town', { exact: true }).inputValue(), 'Kumasi');
    await next();
    await snapshot('delivery');
    await button(/Save unpaid order/).click();
    await dialog.getByText('#RD-123', { exact: true }).waitFor();
    assert.equal(submissions.length, 3);
    assert.equal(submissions[2].paymentMethod, 'COD');
    assert.deepEqual(submissions[2].extras, [{ label: 'Printing', amount: 20 }]);
    assert.equal(submissions[2].deliveryMode, 'outside-accra');
    assert.equal(submissions[2].expectedDeliveryFee, 10);
    assert.equal(submissions[2].phonePayment, undefined);
    await button(/Done/i).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.deepEqual(errors, []);
    console.log('PASS: guided order flow, contact and delivery, extras, discount, MoMo consent, paid and unpaid orders.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
