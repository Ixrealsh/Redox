import assert from 'node:assert/strict';
import test from 'node:test';
import { hire, openAdmin, OWNER } from './support/admin-site.mjs';

const { db, browser, load } = await openAdmin();
const { getDbProducts, getVisibleDbProducts } = await load('catalog-db');
const { fieldsOf } = await load('product-form');
const owner = browser();
await owner.signIn(OWNER.email, OWNER.password);
const maker = browser({ ip: '10.1.0.1' });
await hire(owner, maker, { email: 'maker@example.test', name: 'Efua Maker', permissions: ['products_add'] });
const editor = browser({ ip: '10.1.0.2' });
await hire(owner, editor, { email: 'editor@example.test', name: 'Kojo Editor', permissions: ['products_edit'] });

const photo = 'https://res.cloudinary.com/demo/image/upload/sample.jpg';
const fresh = (changes = {}) => ({
  name: 'Heavy Tee', price: 90, category: 'T-Shirts', description: '', colours: [{ name: 'Black', hex: null, photos: [photo], sizes: [{ size: 'M', stock: 5 }, { size: 'L', stock: null }] }],
  cover: null, badge: null, wholesale: null, material: '100% Cotton', fit: 'True to size', details: [], care: [], ...changes
});
const row = async (id) => (await db.query('SELECT * FROM products WHERE id = $1', [id])).rows[0];
const product = async (id) => (await getDbProducts()).find((entry) => entry.id === id);
const opened = (item) => item.variants.map(({ color, size, inventory, stockStatus }) => ({ color, size, inventory, stockStatus }));
const lastEntry = async (action) => (await db.query('SELECT * FROM admin_activity WHERE action = $1 ORDER BY id DESC LIMIT 1', [action])).rows[0];

test('a worker’s new product waits, hidden, until someone says yes', async () => {
  const made = await maker.post('admin/products', fresh());
  assert.equal(made.waiting, true);
  const saved = await row(made.id);
  assert.deepEqual([saved.visibility, saved.approval, saved.created_by_name, saved.slug], ['hidden', 'waiting', 'Efua Maker', 'heavy-tee']);
  assert.deepEqual([Number(saved.rating), saved.review_count], [0, 0], 'no invented reviews');
  assert.ok(!(await getVisibleDbProducts()).some((entry) => entry.id === made.id), 'customers cannot see it');

  for (const action of ['approve', 'show']) assert.equal((await maker.post('admin/products/[id]', { action }, { id: made.id })).status, 403, `the worker cannot ${action} it`);
  assert.equal((await editor.post('admin/products/[id]', { action: 'show' }, { id: made.id })).status, 409, 'showing it is no way around the OK');
  assert.equal((await owner.post('admin/products/[id]', { action: 'approve' }, { id: made.id })).status, 200);
  assert.ok((await getVisibleDbProducts()).some((entry) => entry.id === made.id));
  assert.equal((await owner.post('admin/products/[id]', { action: 'decline', reason: 'late' }, { id: made.id })).status, 409, 'an approved product cannot be sent back');
});

test('a product that is sent back can be fixed by whoever added it, and waits again', async () => {
  const { id } = await maker.post('admin/products', fresh({ name: 'Second Tee' }));
  await owner.post('admin/products/[id]', { action: 'decline', reason: 'Dark photos' }, { id });
  assert.equal((await row(id)).approval, 'declined');
  const item = await product(id);
  assert.equal((await maker.send('PATCH', 'admin/products/[id]', { id, body: { fields: { ...fieldsOf(item), price: 95 }, opened: opened(item) } })).status, 200);
  assert.deepEqual([(await row(id)).approval, (await row(id)).visibility], ['waiting', 'hidden']);
  await owner.post('admin/products/[id]', { action: 'approve' }, { id });
  const now = await product(id);
  assert.equal((await maker.send('PATCH', 'admin/products/[id]', { id, body: { fields: { ...fieldsOf(now), price: 1 }, opened: opened(now) } })).status, 403, 'once approved it is out of their hands');
  assert.equal((await maker.send('DELETE', 'admin/products/[id]', { id })).status, 403);
});

test('two products with one name get links of their own', async () => {
  const one = await owner.post('admin/products', fresh({ name: 'Same Name' }));
  const two = await owner.post('admin/products', fresh({ name: 'Same Name' }));
  assert.deepEqual([one.waiting, (await row(one.id)).slug, (await row(two.id)).slug], [false, 'same-name', 'same-name-2']);
});

test('a product that would not work is refused in plain words', async () => {
  const cases = [
    [{ name: '' }, /name/], [{ price: 0 }, /price/], [{ colours: [] }, /colour/], [{ colours: [{ name: 'Black', hex: null, photos: [], sizes: [{ size: 'M', stock: 1 }] }] }, /photo/],
    [{ colours: [{ name: 'Black', hex: null, photos: [photo], sizes: [] }] }, /size/], [{ wholesale: { minQuantity: 5, unitPrice: 90 } }, /lower/],
    [{ colours: [fresh().colours[0], { ...fresh().colours[0], name: 'black' }] }, /twice/],
    // A photo that never uploaded used to be saved as text inside the product.
    [{ colours: [{ name: 'Black', hex: null, photos: ['data:image/png;base64,AAAA'], sizes: [{ size: 'M', stock: 1 }] }] }, /Upload/],
    [{ cover: 'javascript:alert(1)' }, /Upload/]
  ];
  for (const [change, words] of cases) {
    const answer = await owner.post('admin/products', fresh(change));
    assert.equal(answer.status, 400);
    assert.match(answer.error, words);
  }
});

test('saving a new price never brings back stock that was sold meanwhile', async () => {
  const { id } = await owner.post('admin/products', fresh({ name: 'Busy Tee' }));
  const item = await product(id);
  // A customer buys 2 while the page is open.
  await db.query(`UPDATE products SET variants = jsonb_set(variants, '{0,inventory}', '3') WHERE id = $1`, [id]);
  const fields = fieldsOf(item);
  fields.price = 85;
  fields.colours[0].sizes[1].stock = 7;
  assert.equal((await editor.send('PATCH', 'admin/products/[id]', { id, body: { fields, opened: opened(item) } })).status, 200);
  const after = await row(id);
  assert.deepEqual([Number(after.price), after.variants.map((variant) => variant.inventory)], [85, [3, 7]], 'the sale stays, the size this person changed is theirs');
  assert.equal(after.updated_by_name, 'Kojo Editor');
});

test('an edit is written down as what changed, and can be undone', async () => {
  const { id } = await owner.post('admin/products', fresh({ name: 'Undo Tee' }));
  const item = await product(id);
  await editor.send('PATCH', 'admin/products/[id]', { id, body: { fields: { ...fieldsOf(item), name: 'Wrong Name', price: 9 }, opened: opened(item) } });
  const entry = await lastEntry('product_edited');
  assert.deepEqual([entry.actor_name, entry.before, entry.after], ['Kojo Editor', { name: 'Undo Tee', price: 90 }, { name: 'Wrong Name', price: 9 }]);
  assert.equal((await maker.post('admin/activity/[id]', undefined, { id: String(entry.id) })).status, 403);
  assert.equal((await editor.post('admin/activity/[id]', undefined, { id: String(entry.id) })).status, 200);
  const back = await row(id);
  assert.deepEqual([back.name, Number(back.price), back.slug], ['Undo Tee', 90, 'undo-tee']);
  assert.equal((await editor.post('admin/activity/[id]', undefined, { id: String(entry.id) })).status, 409, 'once is enough');
});

test('undo refuses when the thing was changed again since', async () => {
  const { id } = await owner.post('admin/products', fresh({ name: 'Twice Tee' }));
  const save = async (price) => { const item = await product(id); await owner.send('PATCH', 'admin/products/[id]', { id, body: { fields: { ...fieldsOf(item), price }, opened: opened(item) } }); };
  await save(50);
  const first = await lastEntry('product_edited');
  await save(60);
  assert.equal((await owner.post('admin/activity/[id]', undefined, { id: String(first.id) })).status, 409);
  assert.equal(Number((await row(id)).price), 60);
  assert.equal((await lastEntry('product_edited')).undone_at, null);
});

test('a removed product leaves the shop and comes back exactly as it was', async () => {
  const { id } = await owner.post('admin/products', fresh({ name: 'Gone Tee', details: ['One, with a comma', '"Quoted"'] }));
  const before = await row(id);
  assert.equal((await editor.send('DELETE', 'admin/products/[id]', { id })).status, 403);
  const { activityId } = await owner.send('DELETE', 'admin/products/[id]', { id });
  assert.equal(await row(id), undefined);
  assert.equal((await editor.post('admin/activity/[id]', undefined, { id: activityId })).status, 403);
  assert.equal((await owner.post('admin/activity/[id]', undefined, { id: activityId })).status, 200);
  assert.deepEqual(await row(id), before);
});

test('the shop’s own product data never carries a worker’s name', async () => {
  const text = JSON.stringify(await getDbProducts());
  for (const name of ['Efua Maker', 'Kojo Editor', 'created_by', 'approval']) assert.ok(!text.includes(name), name);
});

test('the old invented reviews are cleared from every product, once', async () => {
  const { rows } = await db.query('SELECT COUNT(*)::int AS n FROM products WHERE rating <> 0 OR review_count <> 0');
  assert.equal(rows[0].n, 0);
});
