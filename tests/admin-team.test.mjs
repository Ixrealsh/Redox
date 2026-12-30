import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { hire, openAdmin, OWNER, SITE } from './support/admin-site.mjs';

const { db, browser, settle, out } = await openAdmin();
const owner = browser();
const memberId = async (email) => (await db.query('SELECT id FROM admin_members WHERE email = $1', [email])).rows[0]?.id;

const adminRoutes = (folder = new URL('../src/app/api/admin/', import.meta.url), path = 'admin') =>
  readdirSync(folder, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? adminRoutes(new URL(`${encodeURIComponent(entry.name)}/`, folder), `${path}/${entry.name}`) : entry.name === 'route.ts' ? [path] : []));
const methodsOf = (path) => [...readFileSync(new URL(`../src/app/api/${path}/route.ts`, import.meta.url), 'utf8').matchAll(/export async function (GET|POST|PUT|PATCH|DELETE)/g)].map((match) => match[1]);

test('every admin route refuses someone who is not signed in', async () => {
  const stranger = browser();
  const open = ['admin/login', 'admin/logout', 'admin/join'];
  let tried = 0;
  for (const path of adminRoutes()) {
    if (open.includes(path)) continue;
    assert.ok(methodsOf(path).length, `${path} has a handler`);
    for (const method of methodsOf(path)) {
      const answer = await stranger.send(method, path, { id: 'x', body: method === 'GET' || method === 'DELETE' ? undefined : { action: 'updateStatus', orderId: 1 } });
      assert.equal(answer.status, 401, `${method} ${path}`);
      tried += 1;
    }
  }
  assert.ok(tried >= 25, `only ${tried} were tried`);
  for (const cookie of ['', 'x', 'v1.1.abc', 'A'.repeat(43), "' OR 1=1 --"]) {
    stranger.jar.set('admin_session', cookie);
    assert.equal((await stranger.send('GET', 'admin/pulse')).status, 401, `a made-up cookie: ${cookie}`);
  }
});

test('the main admin signs in with a cookie page scripts and other sites cannot use', async () => {
  assert.equal((await owner.signIn(OWNER.email, 'wrong')).status, 401);
  assert.equal((await owner.signIn(` ${OWNER.email.toUpperCase()} `, OWNER.password)).status, 200);
  assert.equal(owner.jar.last.httpOnly, true);
  assert.equal(owner.jar.last.sameSite, 'lax');
  assert.equal((await owner.send('GET', 'admin/pulse')).status, 200);
});

test('another website cannot press buttons for a signed-in admin', async () => {
  for (const origin of ['https://evil.example', 'null', `${SITE}.evil.example`]) {
    assert.equal((await owner.post('admin/team/invites', { email: 'x@example.test', permissions: ['figures'] }, { origin })).status, 403, origin);
  }
});

test('an invite link lets in only the invited email, once', async () => {
  const { link, invite } = await owner.post('admin/team/invites', { email: 'Ama@Example.test', permissions: ['products_add', 'nonsense'] });
  const secret = link.split('#')[1];
  assert.ok(link.startsWith(`${SITE}/admin/join#`), 'the secret sits after the #, which is never sent to a server');
  assert.deepEqual(invite.permissions, ['products_add'], 'only real switches');

  const guest = browser({ ip: '10.0.0.2' });
  const seen = await guest.post('admin/join', { action: 'check', secret });
  assert.equal(seen.emailHint, 'a•••a@example.test');
  assert.ok(!JSON.stringify(seen).includes('ama@example.test'), 'the page never says whose link it is');

  const details = { action: 'accept', secret, name: 'Ama Worker', phone: '0241234567', password: 'good-pass-77' };
  assert.equal((await guest.post('admin/join', { ...details, email: 'thief@example.test' })).status, 403);
  assert.equal((await guest.post('admin/join', { ...details, email: 'ama@example.test', password: 'short1' })).field, 'password');
  assert.equal((await guest.post('admin/join', { ...details, email: 'ama@example.test', password: 'password123' })).field, 'password');
  assert.equal((await guest.post('admin/join', { ...details, email: 'ama@example.test', phone: '12' })).field, 'phone');

  // Asking for more than the invite gives changes nothing, and two presses make one person.
  const greedy = { ...details, email: ' AMA@example.test ', permissions: ['figures'], isOwner: true, is_owner: true };
  const results = await Promise.all([guest.post('admin/join', greedy), browser({ ip: '10.0.0.3' }).post('admin/join', greedy)]);
  assert.deepEqual(results.map((result) => result.status).sort(), [200, 410]);
  const { rows } = await db.query("SELECT permissions, is_owner, password_hash FROM admin_members WHERE email = 'ama@example.test'");
  assert.deepEqual(rows.map((row) => [row.permissions, row.is_owner]), [[['products_add'], false]]);
  assert.match(rows[0].password_hash, /^scrypt\$32768\$8\$3\$/);
  assert.equal((await guest.post('admin/join', { action: 'check', secret })).status, 410, 'the link is used up');
  assert.equal((await guest.send('GET', 'admin/pulse')).status, 401, 'joining alone does not sign anyone in');
});

test('a link stops working after five wrong emails, when it is cancelled, replaced or old', async () => {
  const make = async (email) => { const { link, invite } = await owner.post('admin/team/invites', { email, permissions: ['orders_view'] }); return { secret: link.split('#')[1], id: invite.id }; };
  const accept = (secret, email, ip) => browser({ ip }).post('admin/join', { action: 'accept', secret, email, name: 'Some One', phone: '0241234567', password: 'good-pass-77' });

  const guessed = await make('guess@example.test');
  const tries = [];
  for (let i = 0; i < 6; i += 1) tries.push((await accept(guessed.secret, `try${i}@example.test`, `10.1.0.${i}`)).status);
  assert.deepEqual(tries, [403, 403, 403, 403, 410, 410]);
  assert.equal((await accept(guessed.secret, 'guess@example.test', '10.1.1.1')).status, 410, 'even the right email comes too late');

  const cancelled = await make('cancel@example.test');
  assert.equal((await owner.send('DELETE', 'admin/team/invites', { query: `?id=${cancelled.id}` })).status, 200);
  assert.equal((await accept(cancelled.secret, 'cancel@example.test', '10.1.1.2')).status, 410);

  const first = await make('twice@example.test');
  const second = await make('twice@example.test');
  assert.equal((await accept(first.secret, 'twice@example.test', '10.1.1.3')).status, 410, 'a new link ends the old one');
  await db.query('UPDATE admin_invites SET expires_at = NOW() - INTERVAL \'1 second\' WHERE id = $1', [second.id]);
  assert.equal((await accept(second.secret, 'twice@example.test', '10.1.1.4')).status, 410, 'an old link is dead');
  assert.equal(await memberId('twice@example.test'), undefined);
});

test('the main admin’s own email and people already on the team cannot be invited', async () => {
  assert.equal((await owner.post('admin/team/invites', { email: OWNER.email, permissions: ['figures'] })).status, 400);
  assert.equal((await owner.post('admin/team/invites', { email: 'ama@example.test', permissions: ['figures'] })).status, 409);
});

test('wrong passwords say nothing useful, and stop being accepted after six', async () => {
  const guest = browser({ ip: '10.2.0.1' });
  const known = await guest.signIn('ama@example.test', 'nope-nope-1');
  const unknown = await guest.signIn('nobody@example.test', 'nope-nope-1');
  assert.deepEqual([known.status, known.error], [unknown.status, unknown.error]);
  for (let i = 0; i < 5; i += 1) await guest.signIn('ama@example.test', `guess-${i}-xx`);
  assert.equal((await guest.signIn('ama@example.test', 'good-pass-77')).status, 429, 'too many tries, even with the right one');
  assert.equal((await browser({ ip: '10.2.0.9' }).signIn('ama@example.test', 'good-pass-77')).status, 200, 'the real person elsewhere is not locked out');
});

test('each job opens its own part and nothing else', async () => {
  const seller = browser({ ip: '10.3.0.1' });
  await hire(owner, seller, { email: 'seller@example.test', permissions: ['orders_sell'] });
  const maker = browser({ ip: '10.3.0.2' });
  await hire(owner, maker, { email: 'maker@example.test', permissions: ['products_add'] });

  const closed = {
    maker: [['POST', 'admin/orders', { action: 'updateStatus', orderId: 1, status: 'Processing' }], ['POST', 'admin/orders/create', {}], ['POST', 'admin/sms', { action: 'next', id: '12345678' }], ['PUT', 'admin/homepage', {}], ['PUT', 'admin/delivery-settings', {}], ['GET', 'admin/bot'], ['POST', 'admin/bot', { action: 'learn.now' }]],
    seller: [['POST', 'admin/products', {}], ['PATCH', 'admin/products/[id]', {}], ['DELETE', 'admin/products/[id]'], ['POST', 'admin/orders', { action: 'markPaid', orderId: 1 }], ['POST', 'admin/orders', { action: 'updateStatus', orderId: 1, status: 'Shipped' }], ['POST', 'admin/orders', { action: 'cancel', orderId: 1 }], ['DELETE', 'admin/orders'], ['PUT', 'admin/delivery-settings', {}], ['POST', 'admin/upload', {}]],
    both: [['POST', 'admin/team/invites', { email: 'pal@example.test', permissions: ['figures'] }], ['PATCH', 'admin/team/[id]', { permissions: ['figures'] }], ['POST', 'admin/team/[id]', { action: 'new-password' }], ['DELETE', 'admin/team/[id]'], ['PATCH', 'admin/settings', { smsMaster: false }], ['POST', 'admin/init-db', {}], ['GET', 'admin/waitlist']]
  };
  for (const [who, person] of [['maker', maker], ['seller', seller]]) {
    for (const [method, path, body] of [...closed[who], ...closed.both]) {
      assert.equal((await person.send(method, path, { body, id: 'sample-tee' })).status, 403, `${who}: ${method} ${path}`);
    }
  }
  assert.equal((await seller.send('GET', 'admin/delivery-settings')).status, 200, 'someone selling still sees delivery prices');
});

test('only the main admin can touch the bot’s switches and the number customers pay to', async () => {
  const carer = browser({ ip: '10.3.0.3' });
  await hire(owner, carer, { email: 'carer@example.test', permissions: ['chats'] });
  assert.equal((await carer.post('admin/bot', { action: 'business', business: { momoNumber: '0240000000' } })).status, 403);
  assert.equal((await carer.post('admin/bot', { action: 'settings', settings: { whatsapp: 'off' } })).status, 403);
});

test('nobody can give themselves more', async () => {
  const worker = browser({ ip: '10.4.0.1' });
  await hire(owner, worker, { email: 'climb@example.test', name: 'Kofi Climb', permissions: ['products_add'] });
  await worker.send('PATCH', 'admin/me', { body: { action: 'details', name: 'Kofi New', phone: '0241234567', permissions: ['figures'], isOwner: true, email: OWNER.email } });
  const { rows } = await db.query("SELECT name, email, permissions, is_owner FROM admin_members WHERE email = 'climb@example.test'");
  assert.deepEqual(rows[0], { name: 'Kofi New', email: 'climb@example.test', permissions: ['products_add'], is_owner: false });
  await assert.rejects(db.query("UPDATE admin_members SET is_owner = TRUE WHERE email = 'climb@example.test'"), /admin_members_one_owner/, 'the database itself allows one main admin');
});

test('a changed switch, a sign-out and taking someone off the team all count at once', async () => {
  const phone = browser({ ip: '10.5.0.1' });
  await hire(owner, phone, { email: 'gone@example.test', name: 'Yaw Gone', permissions: ['delivery', 'orders_sell'] });
  const laptop = browser({ ip: '10.5.0.2', agent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/140' });
  await laptop.signIn('gone@example.test', 'good-pass-77');
  const id = await memberId('gone@example.test');
  const saves = (person) => person.send('PUT', 'admin/delivery-settings', { body: {} }).then((answer) => answer.status);
  assert.equal(await saves(phone), 400, 'may, though this was an empty form');
  assert.equal((await owner.send('PATCH', 'admin/team/[id]', { id, body: { permissions: ['orders_sell'] } })).status, 200);
  assert.equal(await saves(phone), 403, 'the very next tap is refused');

  assert.equal((await owner.post('admin/team/[id]', { action: 'sign-out' }, { id })).status, 200);
  assert.deepEqual([(await phone.send('GET', 'admin/pulse')).status, (await laptop.send('GET', 'admin/pulse')).status], [401, 401]);
  await phone.signIn('gone@example.test', 'good-pass-77');

  const waiting = (await owner.post('admin/team/[id]', { action: 'new-password' }, { id })).link.split('#')[1];
  assert.equal((await owner.send('DELETE', 'admin/team/[id]', { id })).status, 200);
  assert.equal((await phone.send('GET', 'admin/pulse')).status, 401);
  assert.equal((await phone.signIn('gone@example.test', 'good-pass-77')).status, 401);
  assert.equal((await phone.post('admin/join', { action: 'accept', secret: waiting, email: 'gone@example.test', password: 'other-pass-88' })).status, 410, 'an open link dies with them');

  // Asked back later: the same person, so their old work keeps its name.
  await hire(owner, browser({ ip: '10.5.0.3' }), { email: 'gone@example.test', name: 'Yaw Back', permissions: ['orders_view'] });
  assert.equal(await memberId('gone@example.test'), id);
});

test('a new-password link signs every device out and ends the old password', async () => {
  const phone = browser({ ip: '10.6.0.1' });
  await hire(owner, phone, { email: 'forgot@example.test', permissions: ['orders_view'] });
  const id = await memberId('forgot@example.test');
  const secret = (await owner.post('admin/team/[id]', { action: 'new-password' }, { id })).link.split('#')[1];
  assert.equal((await phone.post('admin/join', { action: 'accept', secret, email: 'forgot@example.test', password: 'other-pass-88', permissions: ['figures'] })).status, 200);
  assert.equal((await phone.send('GET', 'admin/pulse')).status, 401);
  assert.equal((await phone.signIn('forgot@example.test', 'good-pass-77')).status, 401);
  assert.equal((await phone.signIn('forgot@example.test', 'other-pass-88')).status, 200);
  assert.deepEqual((await db.query('SELECT permissions FROM admin_members WHERE id = $1', [id])).rows[0].permissions, ['orders_view']);
});

test('the main admin cannot be removed, limited or sent a link through the team screen', async () => {
  for (const [method, body] of [['PATCH', { permissions: ['figures'] }], ['POST', { action: 'new-password' }], ['DELETE']]) {
    assert.ok([404, 409].includes((await owner.send(method, 'admin/team/[id]', { id: 'owner', body })).status), method);
  }
  assert.equal((await owner.send('GET', 'admin/pulse')).status, 200);
});

test('a session ends after a week unused, and after thirty days whatever happens', async () => {
  const phone = browser({ ip: '10.7.0.1' });
  await hire(owner, phone, { email: 'idle@example.test', permissions: ['orders_view'] });
  const id = await memberId('idle@example.test');
  await db.query("UPDATE admin_sessions SET last_seen_at = NOW() - INTERVAL '8 days' WHERE member_id = $1", [id]);
  assert.equal((await phone.send('GET', 'admin/pulse')).status, 401);
  await phone.signIn('idle@example.test', 'good-pass-77');
  await db.query('UPDATE admin_sessions SET expires_at = NOW() WHERE member_id = $1', [id]);
  assert.equal((await phone.send('GET', 'admin/pulse')).status, 401);
});

test('a copy of the database lets nobody in', async () => {
  await settle();
  const { link } = await owner.post('admin/team/invites', { email: 'secret@example.test', permissions: ['figures'] });
  const secrets = [link.split('#')[1], owner.jar.get('admin_session'), 'good-pass-77', 'other-pass-88', OWNER.password];
  for (const table of ['admin_members', 'admin_invites', 'admin_sessions', 'admin_activity', 'admin_tries', 'admin_settings']) {
    const everything = JSON.stringify((await db.query(`SELECT * FROM ${table}`)).rows);
    for (const secret of secrets) assert.ok(!everything.includes(secret), `${table} holds no secret`);
  }
});

test('signing out ends the session on the server too', async () => {
  const phone = browser({ ip: '10.8.0.1' });
  await phone.signIn('idle@example.test', 'good-pass-77');
  const cookie = phone.jar.get('admin_session');
  await phone.post('admin/logout', {});
  phone.jar.set('admin_session', cookie);
  assert.equal((await phone.send('GET', 'admin/pulse')).status, 401, 'a copied cookie is worthless afterwards');
});

test('joining and first sign-ins are written down', async () => {
  await settle();
  const { rows } = await db.query("SELECT action, actor_name, target_name FROM admin_activity WHERE action IN ('team_invited', 'team_joined', 'team_removed') ORDER BY id");
  assert.ok(rows.some((row) => row.action === 'team_joined' && row.actor_name === 'Kofi Climb'));
  assert.ok(rows.some((row) => row.action === 'team_removed' && row.actor_name === 'Main admin' && row.target_name === 'Yaw Gone'));
  assert.deepEqual(out.other, [], 'nothing tried to reach another service');
});
