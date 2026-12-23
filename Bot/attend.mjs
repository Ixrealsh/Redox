// Who the WhatsApp bot attends to. The team decides it in Telegram, and nothing else changes it:
//   on    everyone, except the numbers the team stopped
//   only  just the tagged numbers (the switch is off, and these are the exceptions)
//   off   nobody: the bot sends nothing at all
// Kept in the bot's settings (whatsapp, only, stopped), so restarts and new deploys never change it.
// People are kept by number, or by WhatsApp ID when their number is hidden (customer-id.mjs).
import { customerId as digits, isCustomer } from './customer-id.mjs';

export const phoneList = value => [...new Set(String(value || '').split(',').map(digits).filter(isCustomer))];

/** { mode: 'on' | 'only' | 'off', only: [numbers], stopped: [numbers] } */
export function attendance(settings = {}) {
  const only = phoneList(settings.only);
  const stopped = phoneList(settings.stopped);
  return { mode: settings.whatsapp !== 'off' ? 'on' : only.length ? 'only' : 'off', only, stopped };
}

/** Why the bot must stay quiet with this number: 'stopped' (the team said not this person), 'off', or '' (it attends). */
export function quietFor(phone, settings = {}, session = {}) {
  const { mode, only, stopped } = attendance(settings);
  const n = digits(phone);
  if (session?.hold || stopped.includes(n)) return 'stopped';
  return mode === 'on' || only.includes(n) ? '' : 'off';
}

const need = brain => { if (!brain?.setSetting) throw new Error('The bot’s database is not reachable right now, so this can’t be saved. Try again in a minute.'); };
// Settings are read, changed and saved: quick taps one after another go in turn, so none of them is lost.
let turn = Promise.resolve();
const inTurn = fn => (...args) => { const done = turn.then(() => fn(...args)); turn = done.catch(() => {}); return done; };
const without = (list, phone) => list.filter(n => n !== digits(phone)).join(',');

/** Everyone, except the people who were stopped one by one. */
export const attendEveryone = inTurn(async brain => {
  need(brain);
  await brain.setSetting('whatsapp', 'on');
  await brain.setSetting('only', '');
});

/** Completely off. */
export const attendNobody = inTurn(async brain => {
  need(brain);
  await brain.setSetting('only', '');
  await brain.setSetting('whatsapp', 'off');
});

async function onlyThem(brain, phone, { add = false } = {}) {
  need(brain);
  const { mode, only, stopped } = attendance(brain.settings());
  if (stopped.includes(digits(phone))) await brain.setSetting('stopped', without(stopped, phone));
  await brain.setSetting('only', [...(add && mode === 'only' ? only : []), digits(phone)].join(','));
  await brain.setSetting('whatsapp', 'off');
}
/** Just this person. add: keep the people already tagged too. */
export const attendOnly = inTurn(onlyThem);

/** Take the tag off one person. With nobody left tagged, the bot is off. */
export const untag = inTurn(async (brain, phone) => {
  need(brain);
  await brain.setSetting('only', without(attendance(brain.settings()).only, phone));
});

/** Never attend to this person until the team says so. */
export const stopAttending = inTurn(async (brain, phone) => {
  need(brain);
  const { only, stopped } = attendance(brain.settings());
  await brain.setSetting('stopped', [...stopped.filter(n => n !== digits(phone)), digits(phone)].join(','));
  if (only.includes(digits(phone))) await brain.setSetting('only', without(only, phone));
});

/** Let the bot attend to this person again: lifts a stop and, when the bot is not on for everyone, tags them. */
export const attendAgain = inTurn(async (brain, phone) => {
  need(brain);
  const { mode, stopped } = attendance(brain.settings());
  if (stopped.includes(digits(phone))) await brain.setSetting('stopped', without(stopped, phone));
  if (mode !== 'on') await onlyThem(brain, phone, { add: true });
});

/** The team's standing instructions for one customer (kept with what the bot remembers about them). */
export const briefOf = memory => String(memory?.profile?.brief || '').trim();
export async function setBrief(brain, phone, text) {
  need(brain);
  const c = await brain.customer(digits(phone));
  c.profile ||= {};
  const brief = String(text || '').trim().slice(0, 1200);
  if (brief) c.profile.brief = brief; else delete c.profile.brief;
  brain.touch(digits(phone));
  await brain.flush();
  return brief;
}
