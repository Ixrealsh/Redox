import assert from 'node:assert/strict';
import test from 'node:test';
import { deflateRawSync } from 'node:zlib';
import { hire, openAdmin, OWNER } from './support/admin-site.mjs';

const { db, browser, load, out } = await openAdmin();
const { readContactFile } = await load('contact-file');
const { getDbOrders } = await load('catalog-db');
await getDbOrders();
const owner = browser();
await owner.signIn(OWNER.email, OWNER.password);
const texter = browser({ ip: '10.3.0.1' });
await hire(owner, texter, { email: 'texter@example.test', name: 'Adwoa Texter', permissions: ['texts'] });
const packer = browser({ ip: '10.3.0.2' });
await hire(owner, packer, { email: 'packer@example.test', name: 'Kofi Packer', permissions: ['orders_pack'] });

const read = (name, content) => readContactFile(name, typeof content === 'string' ? Buffer.from(content) : content);
const people = (result) => { assert.ok(result.ok, result.error); return result.contacts.map(({ msisdn, name }) => [name ?? '', msisdn]); };

/** A real .xlsx, put together the way Excel does: a zip of small XML files, packed or not. */
function xlsx(files, { packed = true } = {}) {
  const parts = [];
  const list = [];
  let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text);
    const data = packed ? deflateRawSync(raw) : raw;
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(packed ? 8 : 0, 8); head.writeUInt32LE(data.length, 18); head.writeUInt32LE(raw.length, 22); head.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(packed ? 8 : 0, 10); entry.writeUInt32LE(data.length, 20); entry.writeUInt32LE(raw.length, 24); entry.writeUInt16LE(name.length, 28); entry.writeUInt32LE(at, 42);
    parts.push(head, Buffer.from(name), data);
    list.push(entry, Buffer.from(name));
    at += 30 + name.length + data.length;
  }
  const directory = Buffer.concat(list);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, directory, end]);
}
const book = (sheets, shared = []) => ({
  'xl/workbook.xml': `<workbook><sheets>${sheets.map((_, i) => `<sheet name="S${i + 1}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`,
  'xl/_rels/workbook.xml.rels': `<Relationships>${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="x" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`,
  'xl/sharedStrings.xml': `<sst>${shared.map((text) => `<si><t>${text}</t></si>`).join('')}</sst>`,
  ...Object.fromEntries(sheets.map((rows, i) => [`xl/worksheets/sheet${i + 1}.xml`, `<worksheet><sheetData>${rows}</sheetData></worksheet>`]))
});

test('a CSV is read whatever its columns are called or how the numbers are written', () => {
  assert.deepEqual(people(read('a.csv', 'Name,Phone\nAma Boateng,024 123 4567\n"Mensah, Kofi",+233 55 000 0001\nEsi,233200000002\n')), [['Ama Boateng', '233241234567'], ['Mensah, Kofi', '233550000001'], ['Esi', '233200000002']]);
  // Excel in many countries: semicolons, old letters, and the first 0 lost because it took them for sums.
  assert.deepEqual(people(read('b.csv', Buffer.from('Téléphone mobile;Nom;Âge\r\n241234567;Aïcha;31\r\n2.33241234568E+11;Yaw;28\r\n', 'latin1'))).map(([, number]) => number), ['233241234567', '233241234568']);
  // Nothing says what is what: a cell that is a number is one, and the words beside it are the name.
  assert.deepEqual(people(read('c.csv', '1,Ama,0241234567,Accra\n2,Kojo,0551234567,Kumasi\n')), [['Ama', '233241234567'], ['Kojo', '233551234567']]);
});

test('Google contacts: first and last name apart, several numbers in one cell', () => {
  const text = 'First Name,Middle Name,Last Name,Phone 1 - Label,Phone 1 - Value,Phone 2 - Value,E-mail 1 - Value\nAma,,Boateng,Mobile,024 123 4567 ::: 0209999999,,ama@example.test\nShop,,,Work,0302123456,,\n,,,Mobile,0551112223,,\n';
  const result = read('contacts.csv', text);
  assert.deepEqual(people(result), [['Ama Boateng', '233241234567'], ['Ama Boateng', '233209999999'], ['', '233551112223']]);
  assert.deepEqual(result.invalid, ['0302123456'], 'a landline can’t get texts, and it says so');
});

test('the contacts of a phone, also long lines and old letters', () => {
  const card = 'BEGIN:VCARD\r\nVERSION:3.0\r\nN:Boateng;Ama;;;\r\nFN:Ama Boa\r\n teng\r\nitem1.TEL;type=CELL:+233 24 123 4567\r\nTEL;TYPE=HOME:0302 123 456\r\nEND:VCARD\r\n'
    + 'BEGIN:VCARD\nVERSION:2.1\nN;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:;=41=C3=AFcha;;;\nTEL;CELL:0550000001\nEND:VCARD\n';
  const result = read('contacts.vcf', card);
  assert.deepEqual(people(result), [['Ama Boateng', '233241234567'], ['Aïcha', '233550000001']]);
  assert.equal(result.invalid.length, 1);
});

test('an Excel file: words, sums, empty cells, more than one sheet', () => {
  const rows = '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"/><c r="C2"><v>241234567</v></c></row><row r="3"><c r="A3" t="inlineStr"><is><t>Kofi &amp; Sons</t></is></c><c r="C3" t="str"><v>0550000001</v></c></row>';
  const second = '<row r="1"><c r="A1" t="s"><v>1</v></c></row><row r="2"><c r="A2"><v>2.33200000002E11</v></c></row>';
  for (const packed of [true, false]) {
    assert.deepEqual(people(read('people.xlsx', xlsx(book([rows, second], ['Customer name', 'WhatsApp number', 'Ama Boateng']), { packed }))), [['Ama Boateng', '233241234567'], ['Kofi & Sons', '233550000001'], ['', '233200000002']]);
  }
});

test('a plain list, and each number only once', () => {
  const result = read('list.txt', 'Ama 024 123 4567\n0550000001\nAgain 0241234567\nnot a number\n');
  assert.deepEqual([people(result), result.duplicates], [[['Ama', '233241234567'], ['', '233550000001']], 1]);
});

test('files that can’t be read say what to do', () => {
  assert.match(read('old.xls', Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 1, 2])).error, /save it as \.xlsx or CSV/);
  assert.match(read('list.pdf', '%PDF-1.7 …').error, /PDF/);
  assert.match(read('empty.csv', '').error, /empty/);
  assert.match(read('photo.jpg', Buffer.from([0xff, 0xd8, 0xff, 0, 1, 2, 3, 0, 5])).error, /can’t be read/);
  assert.match(read('names.csv', 'Name,Town\nAma,Accra\n').error, /no phone numbers/);
  assert.match(read('abroad.csv', 'Name,Phone\nJohn,+44 7700 900123\n').error, /No Ghana mobile numbers/);
  assert.match(read('broken.xlsx', Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), Buffer.alloc(60)])).error, /damaged/);
  // A few kilobytes that unpack to a hundred megabytes are refused, not unpacked.
  const bomb = xlsx({ ...book(['']), 'xl/worksheets/sheet1.xml': 'x'.repeat(100 * 1024 * 1024) });
  assert.ok(bomb.length < 200_000);
  assert.match(read('bomb.xlsx', bomb).error, /too big or damaged/);
});

const upload = (person, name, content, save = false) => {
  const form = new FormData();
  form.set('file', new File([content], name));
  if (save) form.set('save', 'yes');
  return person.post('admin/contacts', form);
};
const saved = async () => (await db.query('SELECT msisdn, name, source, added_by FROM sms_contacts ORDER BY msisdn')).rows;
const last = async () => (await db.query('SELECT * FROM admin_activity ORDER BY id DESC LIMIT 1')).rows[0];
const FILE = 'Name,Phone\nAma Boateng,0241234567\n,0550000001\nLand,0302123456\n';

test('a file is only looked at first, then kept, with who brought it', async () => {
  for (const nobody of [browser(), packer]) assert.ok([401, 403].includes((await upload(nobody, 'a.csv', FILE, true)).status));
  const look = await upload(texter, 'people.csv', FILE);
  assert.deepEqual([look.status, look.total, look.fresh, look.known, look.named, look.invalid, look.first[0]], [200, 2, 2, 0, 1, 1, { name: 'Ama Boateng', phone: '024 123 4567' }]);
  assert.deepEqual(await saved(), [], 'looking saves nothing');
  const kept = await upload(texter, 'people.csv', FILE, true);
  assert.deepEqual([kept.status, kept.added, kept.message], [200, 2, '2 numbers saved']);
  assert.deepEqual(await saved(), [{ msisdn: '233241234567', name: 'Ama Boateng', source: 'people.csv', added_by: 'Adwoa Texter' }, { msisdn: '233550000001', name: '', source: 'people.csv', added_by: 'Adwoa Texter' }]);
  assert.deepEqual([(await last()).action, (await last()).actor_name, (await last()).after], ['numbers_saved', 'Adwoa Texter', { count: 2 }]);
});

test('the same number is never there twice, and only an empty name is filled', async () => {
  const again = await upload(owner, 'more.csv', 'Name,Phone\nSomebody Else,0241234567\nKofi,0550000001\nEsi,0200000002\n', true);
  assert.deepEqual([again.added, again.message], [1, '1 number saved. 2 were there already']);
  assert.deepEqual((await saved()).map(({ name }) => name), ['Esi', 'Ama Boateng', 'Kofi']);
  assert.equal((await upload(owner, 'more.csv', 'Kofi,0550000001\n', true)).message, 'They were all saved already');
  const typed = await texter.post('admin/contacts', { action: 'add', numbers: 'Yaa 0270000003' });
  assert.deepEqual([typed.status, typed.added], [200, 1]);
  assert.equal((await texter.post('admin/contacts', { action: 'add', numbers: 'hello' })).status, 400);
});

test('someone can be looked up by name or by any way of writing the number', async () => {
  const find = async (text) => (await texter.send('GET', 'admin/contacts', { query: `?q=${encodeURIComponent(text)}` })).people.map(({ name }) => name);
  assert.deepEqual([await find('ama'), await find('024 123'), await find('+233241234567'), await find('%'), await find('nobody')], [['Ama Boateng'], ['Ama Boateng'], ['Ama Boateng'], [], []]);
  assert.equal((await packer.send('GET', 'admin/contacts', { query: '?q=ama' })).status, 403);
});

test('saved numbers can be texted alone or together with every customer, each once', async () => {
  await db.query("INSERT INTO orders (product_id, product_name, product_slug, selected_color, selected_size, price, customer_name, customer_phone, payment_method, status, items, total_quantity, subtotal, payment_status, customer_email, shipping_address, shipping_city) VALUES ('p','P','p','Black','S',10,'Ama From Orders','0241234567','CASH','Delivered','[]'::jsonb,1,10,'paid','','',''), ('p','P','p','Black','S',10,'Only Customer','0209999999','CASH','Delivered','[]'::jsonb,1,10,'paid','','','')");
  const send = async (id, audience) => {
    out.sms.length = 0;
    const started = await texter.post('admin/sms', { action: 'start', id, message: `Hi {name}, ${id}`, audience });
    assert.equal(started.status, 200, started.error);
    const done = await texter.post('admin/sms', { action: 'next', id });
    assert.deepEqual([done.sent, done.waiting], [started.total, 0]);
    return out.sms.map((sms) => Object.values(sms).find((value) => /^Hi/.test(value))).sort();
  };
  assert.deepEqual(await send('campaign-saved', 'saved'), ['Hi Ama, campaign-saved', 'Hi Esi, campaign-saved', 'Hi Kofi, campaign-saved', 'Hi Yaa, campaign-saved']);
  assert.deepEqual(await send('campaign-everyone', 'everyone'), ['Hi Ama, campaign-everyone', 'Hi Esi, campaign-everyone', 'Hi Kofi, campaign-everyone', 'Hi Only, campaign-everyone', 'Hi Yaa, campaign-everyone']);
  assert.deepEqual(await send('campaign-customers', 'all'), ['Hi Ama, campaign-customers', 'Hi Only, campaign-customers']);
});

test('one number or a whole file can go, and customers stay', async () => {
  assert.equal((await packer.post('admin/contacts', { action: 'remove', msisdn: '233550000001' })).status, 403);
  assert.equal((await texter.post('admin/contacts', { action: 'remove', msisdn: '233550000001' })).message, '1 number removed');
  assert.equal((await texter.post('admin/contacts', { action: 'remove', msisdn: '233550000001' })).status, 404);
  const [{ batch }] = (await db.query("SELECT batch FROM sms_contacts WHERE source = 'people.csv'")).rows;
  assert.equal((await texter.post('admin/contacts', { action: 'removeFile', batch })).message, '1 number removed');
  assert.deepEqual((await saved()).map(({ name }) => name), ['Esi', 'Yaa']);
  assert.deepEqual([(await last()).action, (await last()).target_name], ['numbers_removed', 'people.csv']);
  assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM orders WHERE customer_phone = '0241234567'")).rows[0].n, 1);
});
