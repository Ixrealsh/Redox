import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier.startsWith('@/')) return nextResolve(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, context);
  return nextResolve(specifier, context);
} });
const { canLeadHomepage, MAX_CHOSEN_LOOKS, MAX_HERO_LOOKS, MAX_HERO_PRODUCTS, parseHeroPicks, pickHeroProduct, resolveHero, sameHeroPicks } =
  await import('../src/lib/hero-product.ts');
hooks.deregister();

/** A product with one size per colour. `soldOut` colours have no stock, `bare` ones no photo. */
function product(id, colors, { soldOut = [], bare = [], image = `${id}.jpg`, name = `${id} tee` } = {}) {
  return {
    id, slug: id, name, category: '', description: '', price: 80, image, colors,
    colorImages: Object.fromEntries(colors.filter((color) => !bare.includes(color)).map((color) => [color, [`${id}-${color}.jpg`]])),
    variants: colors.map((color) => ({ color, size: 'M', inventory: null, stockStatus: soldOut.includes(color) ? 'out_of_stock' : 'in_stock' }))
  };
}
const shown = (hero) => hero.slides.map((slide) => `${slide.product.id}:${slide.color}`);

const raglan = product('raglan', ['Black/White', 'Red/White']);
const tee = product('tee', ['Black', 'White', 'Red', 'Blue']);
const single = product('single', ['Cream']);
const cap = product('cap', ['Black', 'White'], { name: 'Trucker cap' });

test('with nothing chosen the site leads with the first product that can fill the hero', () => {
  const hero = resolveHero([single, raglan, tee], []);
  assert.equal(hero.automatic, true);
  assert.deepEqual(shown(hero), ['raglan:Black/White', 'raglan:Red/White']);
  assert.equal(pickHeroProduct([cap, tee]).id, 'tee', 'caps need three colour photos to lead on their own');
  assert.deepEqual(resolveHero([], []), { slides: [], products: [], automatic: true });
});

test('the admin can replace the raglan with any product, whatever the shop order', () => {
  const hero = resolveHero([raglan, tee, single], [{ productId: 'tee', colors: [] }]);
  assert.equal(hero.automatic, false);
  assert.deepEqual(shown(hero), ['tee:Black', 'tee:White', 'tee:Red', 'tee:Blue']);
  assert.deepEqual(hero.slides[0].image, 'tee-Black.jpg');

  // Products the automatic rule would never pick still show when asked for.
  assert.deepEqual(shown(resolveHero([raglan, single], [{ productId: 'single', colors: [] }])), ['single:Cream']);
  assert.deepEqual(shown(resolveHero([raglan, cap], [{ productId: 'cap', colors: [] }])), ['cap:Black', 'cap:White']);
});

test('several products show in the order the admin gave, with only the ticked colours', () => {
  const hero = resolveHero([raglan, tee, single], [
    { productId: 'single', colors: [] },
    { productId: 'tee', colors: ['Red', 'Black'] }
  ]);
  assert.deepEqual(shown(hero), ['single:Cream', 'tee:Black', 'tee:Red']);
  assert.deepEqual(hero.products.map((item) => item.id), ['single', 'tee']);
});

test('sold-out colours stay off unless ticked, and a sold-out pick still shows', () => {
  const half = product('half', ['Black', 'White', 'Red'], { soldOut: ['White'] });
  assert.deepEqual(shown(resolveHero([half], [{ productId: 'half', colors: [] }])), ['half:Black', 'half:Red']);
  assert.deepEqual(shown(resolveHero([half], [{ productId: 'half', colors: ['White'] }])), ['half:White']);
  const gone = product('gone', ['Black', 'White'], { soldOut: ['Black', 'White'] });
  assert.deepEqual(shown(resolveHero([raglan, gone], [{ productId: 'gone', colors: [] }])), ['gone:Black', 'gone:White']);
});

test('a product without colour photos shows its main photo; without any photo it is skipped', () => {
  const plain = product('plain', ['Black'], { bare: ['Black'] });
  const hero = resolveHero([raglan, plain], [{ productId: 'plain', colors: [] }]);
  assert.deepEqual(hero.slides.map(({ color, image }) => ({ color, image })), [{ color: '', image: 'plain.jpg' }]);
  const blank = product('blank', ['Black'], { bare: ['Black'], image: '' });
  assert.equal(canLeadHomepage(plain), true);
  assert.equal(canLeadHomepage(blank), false);
  assert.equal(resolveHero([raglan, blank], [{ productId: 'blank', colors: [] }]).automatic, true);
});

test('hidden, deleted or renamed choices never leave the homepage empty', () => {
  assert.deepEqual(shown(resolveHero([raglan, tee], [{ productId: 'deleted', colors: [] }, { productId: 'tee', colors: ['Blue'] }])), ['tee:Blue']);
  const fallback = resolveHero([raglan, tee], [{ productId: 'deleted', colors: [] }]);
  assert.equal(fallback.automatic, true);
  assert.equal(fallback.products[0].id, 'raglan');
  assert.equal(resolveHero([tee], [{ productId: 'tee', colors: ['Old name'] }]).slides.length, 4, 'a renamed colour falls back to all of them');
});

test('places are shared, so one product with many colours cannot push out the next', () => {
  const many = (id) => product(id, Array.from({ length: 20 }, (_, index) => `${id}${index}`));
  const picks = ['a', 'b', 'c'].map((productId) => ({ productId, colors: [] }));
  const hero = resolveHero([many('a'), many('b'), single, many('c')], [...picks, { productId: 'single', colors: [] }]);
  assert.equal(hero.slides.length, MAX_CHOSEN_LOOKS);
  const count = (id) => hero.slides.filter((slide) => slide.product.id === id).length;
  assert.deepEqual(['a', 'b', 'c', 'single'].map(count), [4, 4, 3, 1]);
  assert.equal(resolveHero([many('a')], []).slides.length, MAX_HERO_LOOKS);
});

test('the API only accepts a clean list of picks', () => {
  assert.deepEqual(parseHeroPicks([]), []);
  assert.deepEqual(parseHeroPicks([{ productId: ' tee ', colors: ['Black', 'Black'] }, { productId: 'cap' }]),
    [{ productId: 'tee', colors: ['Black'] }, { productId: 'cap', colors: [] }]);
  for (const bad of [null, {}, 'tee', ['tee'], [{ productId: '' }], [{ productId: 4 }], [{ productId: 'x'.repeat(101) }],
    [{ productId: 'tee' }, { productId: 'tee' }], [{ productId: 'tee', colors: 'Black' }], [{ productId: 'tee', colors: [1] }],
    Array.from({ length: MAX_HERO_PRODUCTS + 1 }, (_, index) => ({ productId: `p${index}` }))]) {
    assert.equal(parseHeroPicks(bad), null, JSON.stringify(bad)?.slice(0, 60));
  }
  assert.ok(sameHeroPicks([{ productId: 'tee', colors: ['A', 'B'] }], [{ productId: 'tee', colors: ['B', 'A'] }]));
  assert.ok(!sameHeroPicks([{ productId: 'tee', colors: [] }], [{ productId: 'tee', colors: ['A'] }]));
  assert.ok(!sameHeroPicks([{ productId: 'a', colors: [] }, { productId: 'b', colors: [] }], [{ productId: 'b', colors: [] }, { productId: 'a', colors: [] }]));
});

test('the choice is stored in one row and survives a second save', async () => {
  const source = await readFile(new URL('../src/lib/homepage-settings-db.ts', import.meta.url), 'utf8');
  const create = source.match(/sql`\s*(CREATE TABLE[\s\S]*?)`/)?.[1];
  const save = source.match(/sql`\s*(INSERT INTO homepage_settings[\s\S]*?)`/)?.[1].replace('${JSON.stringify(picks)}', '$1');
  assert.ok(create && save);
  const db = new PGlite();
  try {
    await db.query(create);
    await db.query(create);
    await db.query(save, [JSON.stringify([{ productId: 'tee', colors: [] }])]);
    await db.query(save, [JSON.stringify([{ productId: 'cap', colors: ['Black'] }])]);
    const { rows } = await db.query('SELECT hero FROM homepage_settings');
    assert.equal(rows.length, 1);
    assert.deepEqual(parseHeroPicks(rows[0].hero), [{ productId: 'cap', colors: ['Black'] }]);
  } finally {
    await db.close();
  }
});
