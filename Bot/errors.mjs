export class BotError extends Error {
  constructor(code, message, retryAfter = 0) { super(message); this.name = 'BotError'; this.code = code; this.retryAfter = retryAfter; }
}
export function errorMessage(error) {
  if (error instanceof BotError) return error.message;
  if (['TimeoutError', 'AbortError'].includes(error?.name)) return 'The request timed out. Your details are kept. Send /retry.';
  return 'The connection failed. Your details are kept. Send /retry.';
}

// Tokens and keys can appear inside URLs or provider messages. Never log them.
const SECRETS = /(bot\d{5,}:[\w-]{20,}|Bearer\s+[\w.-]+|(?:key|token|secret)=[^\s&]+|[a-f0-9]{48,})/gi;

// One readable line: name, code, message and the network cause (ENOTFOUND,
// ECONNREFUSED, UND_ERR_CONNECT_TIMEOUT...). "TypeError" alone hides the reason.
export function describeError(error) {
  if (!error) return 'Unknown error';
  if (typeof error !== 'object') return String(error).replace(SECRETS, '[redacted]').slice(0, 300);
  const head = [error.name || 'Error', error.code && error.code !== error.name ? error.code : ''].filter(Boolean).join(' ');
  let text = error.message ? `${head}: ${error.message}` : head;
  const cause = error.cause;
  if (cause && typeof cause === 'object') text += ` (cause: ${[cause.code, cause.message].filter(Boolean).join(' ')})`;
  return text.replace(SECRETS, '[redacted]').slice(0, 400);
}

export function logError(scope, error) {
  console.error(`[${scope}] ${describeError(error)}`);
}
