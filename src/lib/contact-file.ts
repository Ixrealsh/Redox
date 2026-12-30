import { inflateRawSync } from 'node:zlib';
import { parseNumberList, toGhanaMobile, type ParsedContact } from './sms-broadcast.ts';

/**
 * Reads phone numbers, and the names beside them, out of whatever file a person
 * has: Excel, CSV, the contacts of a phone (.vcf) or a plain list. Nobody has to
 * arrange columns first: a cell that is a Ghana mobile number is one, wherever
 * it stands. Runs on the server only.
 */

/** Hosts refuse bigger uploads anyway, and this is tens of thousands of numbers. */
export const MAX_CONTACT_FILE = 4 * 1024 * 1024;
export const MAX_FILE_CONTACTS = 10_000;
/** What a small file may unpack to. More is not a list of phone numbers. */
const MAX_UNPACKED = 60 * 1024 * 1024;

export interface FileContacts {
  contacts: ParsedContact[];
  /** Looked like a phone number, but not one that can get texts in Ghana. */
  invalid: string[];
  duplicates: number;
}
export type FileResult = ({ ok: true } & FileContacts) | { ok: false; error: string };

export class UnreadableFile extends Error {}

export function readContactFile(name: string, bytes: Uint8Array): FileResult {
  try {
    const found = read(name.toLowerCase(), Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    if (found.contacts.length > MAX_FILE_CONTACTS) return { ok: false, error: `That file has ${found.contacts.length.toLocaleString('en-GH')} numbers. Bring in at most ${MAX_FILE_CONTACTS.toLocaleString('en-GH')} at once.` };
    if (!found.contacts.length) return { ok: false, error: found.invalid.length ? `No Ghana mobile numbers in there. The first one it saw was “${found.invalid[0]}”.` : 'There are no phone numbers in that file.' };
    return { ok: true, ...found };
  } catch (error) {
    if (error instanceof UnreadableFile) return { ok: false, error: error.message };
    console.error('[contacts] Reading a file failed:', error);
    return { ok: false, error: 'That file could not be read. Save it as Excel (.xlsx) or CSV and try again.' };
  }
}

function read(name: string, bytes: Buffer): FileContacts {
  if (!bytes.length) throw new UnreadableFile('That file is empty.');
  if (bytes.subarray(0, 4).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]))) throw new UnreadableFile('That is an old Excel file. Open it, save it as .xlsx or CSV, and choose that one.');
  if (bytes.subarray(0, 4).toString('latin1') === '%PDF') throw new UnreadableFile('A PDF can’t be read. Use Excel, CSV, a contacts file (.vcf) or a text file.');
  if (bytes.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))) return fromRows(readXlsx(bytes));
  const text = decodeText(bytes);
  if (/^\s*BEGIN:VCARD/i.test(text)) return fromVcard(text);
  if (/[\u0000-\u0008\u000e-\u001f]/.test(text.slice(0, 4000))) throw new UnreadableFile('That kind of file can’t be read. Use Excel, CSV, a contacts file (.vcf) or a text file.');
  const separator = separatorOf(text);
  // A plain list, one person on a line, reads best word by word: "Ama 024 123 4567".
  if (!separator || name.endsWith('.txt') && separator === ' ') return parseNumberList(text);
  return fromRows(readCsv(text, separator));
}

/** UTF-8, or what Excel on Windows writes: UTF-16 with a mark in front, or the old Western letters. */
function decodeText(bytes: Buffer): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

// ── Tables ────────────────────────────────────────────────────────

/** The sign between the columns: the one most lines agree on. */
function separatorOf(text: string): string | null {
  const lines = text.split(/\r\n|\n|\r/).filter((line) => line.trim()).slice(0, 30);
  const said = /^sep=(.)$/i.exec(lines[0] ?? '')?.[1];
  if (said) return said;
  let best: { sign: string; lines: number } | null = null;
  for (const sign of ['\t', ';', ',', '|']) {
    const count = lines.filter((line) => line.replace(/"[^"]*"/g, '').includes(sign)).length;
    if (count > (best?.lines ?? 0)) best = { sign, lines: count };
  }
  return best && best.lines * 2 >= lines.length ? best.sign : null;
}

/** Quoted cells may hold the separator, line ends and doubled quotes. */
export function readCsv(text: string, separator: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const letter = text[index]!;
    if (quoted) {
      if (letter !== '"') cell += letter;
      else if (text[index + 1] === '"') { cell += '"'; index += 1; } else quoted = false;
    } else if (letter === '"' && !cell.trim()) { quoted = true; cell = ''; }
    else if (letter === separator) { row.push(cell); cell = ''; }
    else if (letter === '\n' || letter === '\r') {
      if (letter === '\r' && text[index + 1] === '\n') index += 1;
      rows.push([...row, cell]);
      row = [];
      cell = '';
    } else cell += letter;
  }
  if (cell || row.length) rows.push([...row, cell]);
  return rows;
}

const FULL_NAME = /^(?:(?:full|customer|contact|client|display)[\s_-]*)?names?$/i;
const FIRST_NAME = /^(?:first|given)[\s_-]*name$|^other[\s_-]*names?$/i;
const LAST_NAME = /^(?:last|family)[\s_-]*name$|^surname$/i;
const PHONE_HEAD = /phone|mobile|tel|number|contact|whats\s*app|momo|sms|cell/i;

/** 2.33241234567E+11 is how a spreadsheet writes a long number down. */
function plainNumber(cell: string): string {
  const text = cell.trim();
  if (/^\d(?:\.\d+)?e\+?\d+$/i.test(text)) return Number(text).toFixed(0);
  return /^\d+\.0+$/.test(text) ? text.slice(0, text.indexOf('.')) : text;
}

const letters = (cell: string) => (cell.match(/\p{L}/gu) ?? []).length;
const isName = (cell: string) => letters(cell) >= 2 && !/[@/\\]|https?:/i.test(cell) && !/\d{3}/.test(cell);

export function fromRows(rows: string[][]): FileContacts {
  const cells = rows.map((row) => row.map(plainNumber)).filter((row) => row.some(Boolean));
  // The first line names the columns when it has no number in it, and one of the words we know.
  const head = cells[0]?.some((cell) => toGhanaMobile(cell)) ? undefined : cells[0]?.map((cell) => cell.replace(/^\uFEFF/, '').trim());
  const titled = head?.some((cell) => FULL_NAME.test(cell) || FIRST_NAME.test(cell) || LAST_NAME.test(cell) || PHONE_HEAD.test(cell)) ? head : undefined;
  const column = (test: RegExp) => titled?.findIndex((cell) => test.test(cell)) ?? -1;
  const [full, first, last] = [column(FULL_NAME), column(FIRST_NAME), column(LAST_NAME)];

  const list = collector();
  for (const row of titled ? cells.slice(1) : cells) {
    const numbers: string[] = [];
    row.forEach((cell, index) => {
      // Google puts several numbers in one cell with ":::" between them.
      for (const part of cell.split(/:::|[;,/|\n]| or /i).map((entry) => entry.trim()).filter(Boolean)) {
        const digits = part.replace(/\D/g, '');
        if (/^[+()\d\s.\-']+$/.test(part) && toGhanaMobile(digits)) numbers.push(toGhanaMobile(digits)!);
        // Only a column that says it holds phones is worth a complaint; an age or a price is not.
        else if (digits.length >= 7 && /^[+()\d\s.e\-']+$/i.test(part) && (!titled || PHONE_HEAD.test(titled[index] ?? ''))) list.invalid.push(part);
      }
    });
    const parts = [first, last].map((index) => (index >= 0 ? row[index] ?? '' : '')).filter((part) => letters(part));
    const name = (full >= 0 && isName(row[full] ?? '') ? row[full]! : parts.length ? parts.join(' ') : titled ? '' : row.find(isName) ?? '');
    for (const msisdn of numbers) list.add(msisdn, numbers.length ? name : '');
  }
  return list.done();
}

/** Each number once, with the first name anyone gave it. */
function collector() {
  const byNumber = new Map<string, ParsedContact>();
  const invalid: string[] = [];
  let duplicates = 0;
  return {
    invalid,
    add(msisdn: string, name: string) {
      const clean = name.replace(/\s+/g, ' ').trim().slice(0, 60);
      const known = byNumber.get(msisdn);
      if (known) {
        duplicates += 1;
        if (!known.name && clean) known.name = clean;
      } else byNumber.set(msisdn, clean ? { msisdn, name: clean } : { msisdn });
    },
    done: (): FileContacts => ({ contacts: [...byNumber.values()], invalid: invalid.slice(0, 200), duplicates })
  };
}

// ── Contacts of a phone ───────────────────────────────────────────

function fromVcard(text: string): FileContacts {
  const list = collector();
  // A long line goes on in the next one, which starts with a space; older phones end it with "=".
  const lines = text.replace(/\r\n?/g, '\n').replace(/=\n(?=[^\n])/g, '').replace(/\n[ \t]/g, '').split('\n');
  let name = '';
  let numbers: string[] = [];
  for (const line of lines) {
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const [key = '', ...options] = line.slice(0, colon).toUpperCase().replace(/^ITEM\d+\./, '').split(';');
    const raw = line.slice(colon + 1).trim();
    const value = options.some((option) => /QUOTED-PRINTABLE/.test(option)) ? fromQuotedPrintable(raw) : raw.replace(/\\([,;\\])/g, '$1');
    if (key === 'BEGIN') { name = ''; numbers = []; }
    else if (key === 'FN') name = value || name;
    else if (key === 'N' && !name) name = value.split(';').slice(0, 2).reverse().filter(Boolean).join(' ');
    else if (key === 'TEL') numbers.push(value.replace(/^tel:/i, ''));
    else if (key === 'END') {
      for (const number of numbers) {
        const msisdn = toGhanaMobile(number);
        if (msisdn) list.add(msisdn, letters(name) ? name : ''); else if (number.replace(/\D/g, '').length >= 7) list.invalid.push(number);
      }
    }
  }
  return list.done();
}

const fromQuotedPrintable = (value: string): string => Buffer.from(value.replace(/=([0-9A-F]{2})/gi, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16))), 'latin1').toString('utf8');

// ── Excel ─────────────────────────────────────────────────────────

/** An .xlsx is a zip of small XML files. Only the parts asked for are ever unpacked. */
function unzip(bytes: Buffer): (name: string) => string | null {
  // The list of files is at the end, before a note of at most 64 KB.
  let end = bytes.length - 22;
  const stop = Math.max(0, end - 65_535);
  while (end >= stop && bytes.readUInt32LE(end) !== 0x06054b50) end -= 1;
  if (end < stop) throw new UnreadableFile('That Excel file is damaged. Save it again and try once more.');
  const files = new Map<string, { method: number; size: number; at: number }>();
  let at = bytes.readUInt32LE(end + 16);
  for (let left = bytes.readUInt16LE(end + 10); left > 0 && at + 46 <= bytes.length && bytes.readUInt32LE(at) === 0x02014b50; left -= 1) {
    const [nameSize, extraSize, noteSize] = [bytes.readUInt16LE(at + 28), bytes.readUInt16LE(at + 30), bytes.readUInt16LE(at + 32)];
    files.set(bytes.toString('utf8', at + 46, at + 46 + nameSize).replace(/^\//, ''), { method: bytes.readUInt16LE(at + 10), size: bytes.readUInt32LE(at + 20), at: bytes.readUInt32LE(at + 42) });
    at += 46 + nameSize + extraSize + noteSize;
  }
  let room = MAX_UNPACKED;
  return (name) => {
    const file = files.get(name);
    if (!file) return null;
    const start = file.at + 30 + bytes.readUInt16LE(file.at + 26) + bytes.readUInt16LE(file.at + 28);
    const packed = bytes.subarray(start, start + file.size);
    try {
      const data = file.method === 0 ? packed : inflateRawSync(packed, { maxOutputLength: room });
      room -= data.length;
      if (room <= 0) throw new Error('too big');
      return data.toString('utf8');
    } catch {
      throw new UnreadableFile('That Excel file is too big or damaged. Save the numbers as CSV and try again.');
    }
  };
}

const fromXml = (text: string): string => text.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(amp|lt|gt|quot|apos));/gi, (_, decimal, hex, name) =>
  name ? ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" } as Record<string, string>)[name.toLowerCase()]! : String.fromCodePoint(Math.min(Number(decimal ?? `0x${hex}`), 0x10ffff)));
/** The words of a cell, without the ones that only say how to read it out loud. */
const wordsOf = (xml: string): string => [...xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((match) => fromXml(match[1]!)).join('');
const columnOf = (ref: string): number => [...ref.replace(/\d/g, '')].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0) - 1;

/** Every sheet, one after the other. */
function readXlsx(bytes: Buffer): string[][] {
  const open = unzip(bytes);
  const book = open('xl/workbook.xml');
  if (!book) throw new UnreadableFile('That is not an Excel file. Use .xlsx, CSV, a contacts file (.vcf) or a text file.');
  const links = new Map([...(open('xl/_rels/workbook.xml.rels') ?? '').matchAll(/<Relationship\b[^>]*>/g)].map(([tag]) => [/\bId="([^"]+)"/.exec(tag)?.[1], /\bTarget="([^"]+)"/.exec(tag)?.[1]]));
  const shared = [...(open('xl/sharedStrings.xml') ?? '').matchAll(/<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g)].map((match) => wordsOf(match[1]!));
  const rows: string[][] = [];
  for (const [tag] of [...book.matchAll(/<sheet\b[^>]*>/g)].slice(0, 20)) {
    const target = links.get(/\br:id="([^"]+)"/.exec(tag)?.[1]);
    const sheet = target ? open(target.startsWith('/') ? target.slice(1) : `xl/${target}`) : null;
    if (!sheet) continue;
    const table: string[][] = [];
    for (const [, inner] of sheet.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const row: string[] = [];
      for (const [, options = '', body = ''] of inner!.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const ref = /\br="([A-Z]{1,3})\d+"/.exec(options)?.[1];
        const place = ref ? columnOf(ref) : row.length;
        const type = /\bt="(\w+)"/.exec(options)?.[1];
        const value = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? '';
        while (row.length < place) row.push('');
        row[place] = type === 's' ? shared[Number(value)] ?? '' : type === 'inlineStr' ? wordsOf(body) : fromXml(value);
      }
      table.push(row);
    }
    // Each sheet can have its own line of titles, so they are read apart and only then put together.
    rows.push(...withoutTitles(table, rows.length === 0));
  }
  return rows;
}

/** A second sheet's titles are not a person. The first sheet keeps its own: they name the columns. */
const withoutTitles = (table: string[][], keep: boolean): string[][] => (keep || table[0]?.some((cell) => toGhanaMobile(plainNumber(cell ?? ''))) ? table : table.slice(1));
