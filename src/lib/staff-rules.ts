/** The rules for joining the team, shared by the form and the server so both always say the same. */
import { formatGhanaPhone, isValidGhanaPhone } from './phone.ts';

/** How long an invite link works. */
export const INVITE_HOURS = 48;
/** Wrong emails on one link before it stops working for good. */
export const INVITE_MAX_WRONG = 5;

const TOO_COMMON = ['password', 'passw0rd', '12345678', 'qwertyui', 'iloveyou', 'redox', 'admin', 'welcome', 'abcd1234', '11111111'];

export const cleanEmail = (value: unknown): string => String(value ?? '').trim().toLowerCase();
export const isEmail = (value: string): boolean => value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value);
export const cleanName = (value: unknown): string => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);

/** Why this password is not good enough, or null when it is. */
export function passwordProblem(password: string, about: { email?: string; name?: string } = {}): string | null {
  if (password.length < 8) return 'Use at least 8 letters and numbers.';
  if (password.length > 200) return 'That password is too long.';
  if (!/\p{L}/u.test(password) || !/\d/.test(password)) return 'Use both letters and numbers.';
  const low = password.toLowerCase();
  if (TOO_COMMON.some((word) => low.startsWith(word) || low === word)) return 'That one is easy to guess. Try another.';
  const own = [about.email?.split('@')[0], ...(about.name?.split(' ') ?? [])].map((part) => part?.toLowerCase() ?? '').filter((part) => part.length >= 4);
  if (own.some((part) => low.startsWith(part) && low.length - part.length < 5)) return 'Don’t use your own name. Try another.';
  return null;
}

export function phoneProblem(phone: string): string | null {
  return isValidGhanaPhone(formatGhanaPhone(phone)) ? null : 'Type a Ghana phone number, like 024 123 4567.';
}

/** "k•••a@gmail.com": enough to recognise your own address, not enough to guess someone else's. */
export function maskEmail(email: string): string {
  const [name = '', host = ''] = email.split('@');
  return `${name.slice(0, 1)}•••${name.length > 2 ? name.slice(-1) : ''}@${host}`;
}
