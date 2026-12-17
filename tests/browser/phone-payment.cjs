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
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const product = { id: 'test-tee', slug: 'test-tee', name: 'Payment Test Tee', price: 100,
      image: '', images: [], category: 'tees', collectionSlug: '', description: '', visibility: 'visible',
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
        response = { success: true, duplicate: false, smsSent: false, paymentMessage: 'Approve the request on the customer phone.',
          order: { ...body, id: 123, source: 'admin', price: 100, totalQuantity: 1,
            paymentReference: body.phonePayment ? 'RDX-IP-browser-fixture' : undefined,
            paymentMethod: body.phonePayment ? 'PAYSTACK' : body.paymentMethod,
            paymentStatus: body.paidNow ? 'paid' : 'unpaid', status: body.phonePayment ? 'Awaiting Payment' : 'Pending',
            smsDeferred: true, createdAt: new Date().toISOString() } };
      }
      return route.fulfill({ json: response });
    });
    await page.goto(`${origin}/admin`);
    await page.getByRole('button', { name: 'Initialize & Seed Database Now', exact: true }).click();
    await page.getByRole('button', { name: /^Orders/ }).first().click();
    await page.getByRole('button', { name: /New order/i }).first().click();
    await page.getByRole('button', { name: /Payment Test Tee/ }).click();
    await page.getByRole('button', { name: /Add size M/ }).click();
    await page.getByPlaceholder('024 XXX XXXX').fill('0240000000');
    await page.getByRole('radio', { name: /Customer collection/ }).click();
    await page.getByRole('button', { name: 'Request MoMo payment', exact: true }).click();
    const submit = page.getByRole('button', { name: /Create order & request MoMo/ });
    assert.equal(await submit.isDisabled(), true, 'consent is mandatory');
    const consent = page.getByRole('checkbox', { name: /Customer agrees to this total/ });
    await consent.check();
    assert.equal(await submit.isEnabled(), true, 'email is optional');
    const discount = page.getByText('Discount', { exact: true }).locator('..').locator('input');
    await discount.fill('10');
    assert.equal(await consent.isChecked(), false, 'changing total invalidates consent');
    await discount.fill('0');
    await page.getByRole('combobox', { name: 'Customer network' }).selectOption('vod');
    assert.equal(await consent.isChecked(), false, 'changing network invalidates consent');
    assert.equal(await submit.isDisabled(), true);
    await consent.check();
    await page.getByPlaceholder('024 XXX XXXX').fill('0200000000');
    assert.equal(await consent.isChecked(), false, 'changing number invalidates consent');
    await consent.check();
    await submit.click();
    await page.getByText('Approve the request on the customer phone.', { exact: true }).waitFor();
    assert.equal(submissions.length, 1);
    assert.equal(submissions[0].customerEmail, '');
    assert.equal(submissions[0].paymentMethod, 'MOMO');
    assert.equal(submissions[0].paidNow, false);
    assert.deepEqual(submissions[0].phonePayment, { provider: 'vod', expectedTotal: 100, customerConsented: true });
    await page.getByRole('button', { name: '+ New order', exact: true }).click();
    await page.getByRole('button', { name: /Payment Test Tee/ }).click();
    await page.getByRole('button', { name: /Add size M/ }).click();
    await page.getByRole('radio', { name: /Customer collection/ }).click();
    await page.getByRole('button', { name: 'Already paid', exact: true }).click();
    await page.getByRole('button', { name: 'MoMo already received', exact: true }).click();
    await page.getByRole('button', { name: /^Create order ·/ }).click();
    await page.getByText('#RD-123', { exact: true }).waitFor();
    assert.equal(submissions.length, 2);
    assert.equal(submissions[1].paidNow, true);
    assert.equal(submissions[1].paymentMethod, 'MOMO');
    assert.equal(submissions[1].phonePayment, undefined);
    assert.deepEqual(errors, []);
    console.log('PASS: browser creation flow, optional email, consent invalidation, and already-paid MoMo. No live API calls.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
