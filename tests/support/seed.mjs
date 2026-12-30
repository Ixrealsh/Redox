/** Made-up shop data for safe mode. No real customer, order or number is in here. */
const NAMES = ['Ama Sample', 'Kofi Test', 'Esi Example', 'Yaw Demo', 'Akua Trial', 'Kojo Mock', 'Abena Sketch', 'Kwame Draft', 'Efua Model', 'Nana Pretend'];
const PLACES = ['East Legon', 'Madina', 'Osu', 'Tema Community 1', 'Spintex', 'Kasoa'];

const variants = (id, colours, sizes, stock) =>
  colours.flatMap((color, c) => sizes.map((size, s) => {
    const inventory = stock === null ? null : Math.max(0, stock - c * 2 - s);
    return { id: `${id}-${c}-${size}`, size, color, inventory, stockStatus: inventory === 0 ? 'out_of_stock' : 'in_stock', sku: `RD-${id}-${c}-${size}`.toUpperCase() };
  }));

export const SAMPLE_PRODUCTS = [
  ['sample-tee', 'Sample Heavy Tee', 'T-Shirts', 120, ['Black', 'White'], 8],
  ['sample-hoodie', 'Sample Hoodie', 'Hoodies', 280, ['Black', 'Grey'], 5],
  ['sample-cap', 'Sample Cap', 'Caps', 80, ['Black'], null],
  ['sample-polo', 'Sample Polo', 'Polos', 150, ['Navy', 'Cream'], 3]
].map(([id, name, category, price, colours, stock], index) => ({
  id, slug: id, name, collection_slug: '', collection_name: '', category, price, badge: null,
  image: '/assets/icons/redoxlogo.png', secondary_image: null, image_alt: name, colors: colours,
  color_hex: Object.fromEntries(colours.map((colour) => [colour, '#555555'])), variants: variants(id, colours, ['S', 'M', 'L', 'XL'], stock),
  description: 'A sample product for testing.', story: '', details: [], care: [], material: '100% Cotton', fit: 'True to size',
  rating: 4.8, review_count: 24, color_images: Object.fromEntries(colours.map((colour) => [colour, ['/assets/icons/redoxlogo.png']])),
  visibility: 'visible', wholesale_min_quantity: null, wholesale_price: null, sort_order: index + 1
}));

export async function createProductsTable(db) {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS products (
      id VARCHAR(100) PRIMARY KEY, slug VARCHAR(255) UNIQUE NOT NULL, name VARCHAR(255) NOT NULL,
      collection_slug VARCHAR(255) NOT NULL, collection_name VARCHAR(255) NOT NULL, category VARCHAR(150) NOT NULL,
      price NUMERIC NOT NULL, badge VARCHAR(100), image TEXT NOT NULL, secondary_image TEXT, image_alt TEXT NOT NULL,
      colors TEXT[] NOT NULL, color_hex JSONB NOT NULL, variants JSONB NOT NULL, description TEXT NOT NULL, story TEXT NOT NULL,
      details TEXT[] NOT NULL, care TEXT[] NOT NULL, material VARCHAR(255) NOT NULL, fit VARCHAR(255) NOT NULL,
      rating NUMERIC NOT NULL, review_count INTEGER NOT NULL, color_images JSONB DEFAULT '{}'::jsonb,
      visibility VARCHAR(20) NOT NULL DEFAULT 'visible', wholesale_min_quantity INTEGER, wholesale_price NUMERIC,
      sort_order INTEGER, created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS drops (slug TEXT PRIMARY KEY, name TEXT NOT NULL, status TEXT NOT NULL, release_date TIMESTAMPTZ NOT NULL, item_count INTEGER NOT NULL, summary TEXT NOT NULL, image TEXT NOT NULL, created_at TIMESTAMPTZ DEFAULT NOW());
    CREATE TABLE IF NOT EXISTS collections (slug TEXT PRIMARY KEY, name TEXT NOT NULL, tagline TEXT NOT NULL, description TEXT NOT NULL, image TEXT NOT NULL, product_slugs TEXT[] NOT NULL, created_at TIMESTAMPTZ DEFAULT NOW());
    CREATE TABLE IF NOT EXISTS lookbooks (slug TEXT PRIMARY KEY, title TEXT NOT NULL, season TEXT NOT NULL, dek TEXT NOT NULL, image TEXT NOT NULL, featured_product_slugs TEXT[] NOT NULL, created_at TIMESTAMPTZ DEFAULT NOW());
    CREATE TABLE IF NOT EXISTS waitlist (id SERIAL PRIMARY KEY, email TEXT NOT NULL, drop_slug TEXT NOT NULL, created_at TIMESTAMPTZ DEFAULT NOW());
    CREATE TABLE IF NOT EXISTS schema_migrations (name VARCHAR(160) PRIMARY KEY, applied_at TIMESTAMP WITH TIME ZONE DEFAULT NOW());
  `);
}

export async function seedProducts(db, products = SAMPLE_PRODUCTS) {
  for (const product of products) {
    await db.query('INSERT INTO products SELECT * FROM jsonb_populate_record(NULL::products, $1::jsonb) ON CONFLICT DO NOTHING', [
      JSON.stringify({ created_at: new Date().toISOString(), ...product })
    ]);
  }
}

/** Orders in every state the shop has, spread over the last six weeks. Needs the orders table to exist. */
export async function seedOrders(db, count = 180) {
  const { rows: products } = await db.query('SELECT id, slug, name, price, variants FROM products ORDER BY sort_order');
  const now = Date.now();
  for (let i = 0; i < count; i += 1) {
    const product = products[i % products.length];
    const variant = product.variants[i % product.variants.length];
    const quantity = (i % 3) + 1;
    const inPerson = i % 3 === 0;
    // Newest last, so ids run in time order like the real table.
    const age = (count - 1 - i) * 5.5 * 3_600_000 + 60_000;
    const recent = count - 1 - i;
    const unpaid = !inPerson && i % 7 === 0;
    const status = unpaid ? (i % 2 ? 'Payment Failed' : 'Awaiting Payment') : recent < 6 ? 'Pending' : recent < 12 ? 'Processing' : recent < 18 ? 'Shipped' : i % 23 === 0 ? 'Cancelled' : 'Delivered';
    const total = Number(product.price) * quantity;
    const created = new Date(now - age).toISOString();
    await db.query(
      `INSERT INTO orders (product_id, product_name, product_slug, selected_color, selected_size, price, customer_name, customer_phone, customer_email,
        shipping_address, shipping_city, payment_method, momo_network, status, items, total_quantity, subtotal, service_charge, payment_status, payment_reference,
        paid_at, amount_paid, payment_verified_by, source, created_at, fulfilment_started_at, stock_reserved, sms_sent, delivery_method, delivery_fee)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16,$6,0,$17,$18,$19::timestamptz,$20,$21,$22,$23::timestamptz,$24::timestamptz,$25,$26,$27,0)`,
      [product.id, product.name, product.slug, variant.color, variant.size, total, NAMES[i % NAMES.length], `02400000${String(i % 40).padStart(2, '0')}`, inPerson ? '' : 'customer@example.test',
        PLACES[i % PLACES.length], 'Greater Accra', inPerson ? 'CASH' : 'PAYSTACK', null, status,
        JSON.stringify([{ productId: product.id, productSlug: product.slug, productName: product.name, color: variant.color, size: variant.size, sku: variant.sku, quantity, unitPrice: Number(product.price), lineTotal: total }]),
        quantity, unpaid ? (i % 2 ? 'failed' : 'unpaid') : 'paid', inPerson ? null : `SAFE-${i}`, unpaid ? null : created, unpaid ? null : total,
        unpaid ? null : inPerson ? 'admin' : 'webhook', inPerson ? 'admin' : 'web', created,
        ['Processing', 'Shipped'].includes(status) ? new Date(now - (recent % 6) * 3_600_000).toISOString() : null, !unpaid, !unpaid, inPerson ? 'none' : 'standard']
    );
  }
}
