/**
 * GSM-7 helpers for SMS text. Kept free of imports so they run anywhere:
 * the server, the admin composer's live counter, and the test runner.
 */

/** GSM-7 fits 160 chars in one segment, or 153 each once a message is concatenated. */
export function countSmsSegments(message: string): number {
  return message.length <= 160 ? 1 : Math.ceil(message.length / 153);
}

/**
 * A single character outside GSM-7 silently downgrades the whole message to
 * UCS-2, halving the segment size from 160 to 70 chars and multiplying the
 * credits charged. `GH₵`, `•` and `—` are all outside GSM-7.
 *
 * Rather than enumerate GSM-7 (which includes accented and Greek letters), we
 * keep only printable ASCII and newline, minus the eight ASCII characters that
 * live in GSM-7's *extended* table and therefore cost two septets each.
 */
const NON_PRINTABLE_ASCII = /[^\n\x20-\x7E]/g;
const GSM7_EXTENDED_CHARS = /[\^{}\\\[\]~|`]/g;

const TRANSLITERATIONS: Record<string, string> = {
  '₵': '',
  '•': '-',
  '—': '-',
  '–': '-',
  '’': "'",
  '‘': "'",
  '“': '"',
  '”': '"',
  '…': '...'
};

/** Force a string into the GSM-7 alphabet so the message bills as 160-char segments. */
export function toGsm7(input: string): string {
  return input
    .replace(/[₵•—–’‘“”…]/g, (char) => TRANSLITERATIONS[char] ?? '')
    // NFKD splits "é" into "e" + a combining accent; the strip below drops the accent.
    .normalize('NFKD')
    .replace(NON_PRINTABLE_ASCII, '')
    .replace(GSM7_EXTENDED_CHARS, '');
}
