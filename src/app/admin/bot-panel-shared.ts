import type { BotInboxItem, BotNote, BotQuestion, BotSettings, LearnerStatus } from '@/lib/bot-brain';
import type { BusinessFacts } from '@/lib/bot-messages';

/** What the bot itself reports (asked live; may be offline). */
export type BotStatus =
  | {
      online: true;
      whatsapp: {
        enabled: boolean;
        numbers?: number;
        /** As the bot stores them: when and what, or empty when nothing happened yet. */
        lastWebhook?: { at?: number; event?: string } | '' | null;
        lastSendError?: { at?: number; to?: string; error?: string } | '' | null;
        queued?: number;
        chats?: number;
      };
      brain: { store?: string; knowledge?: number; openQuestions?: number; customers30d?: number; openInbox?: number } | null;
      ai: string[];
    }
  | { online: false; error: string };

export interface BotData {
  settings: BotSettings;
  business: BusinessFacts;
  learner: LearnerStatus;
  botUrl: string;
  notes: BotNote[];
  questions: BotQuestion[];
  inbox: BotInboxItem[];
  bot: BotStatus;
}

/** Runs one admin action. Shows the outcome and reloads; resolves to the response, or null when it failed. */
export type BotAct = (body: Record<string, unknown>, success: string | ((result: any) => string)) => Promise<any | null>;

export const DAY = 86400000;

export function ago(at?: number, now = Date.now()): string {
  if (!at) return 'never';
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  const d = Math.round(s / 86400);
  return d === 1 ? 'yesterday' : `${d} days ago`;
}

// People with a WhatsApp username can hide their number: they are known by an ID like GH.1000… instead.
export const hasPhone = (phone: string) => /^\+?\d[\d\s-]*$/.test(phone);
export const showPhone = (phone: string) => (phone && !hasPhone(phone) ? 'number hidden by WhatsApp' : phone ? `+${phone.replace(/\D/g, '')}` : '');
export const waLink = (phone: string) => `https://wa.me/${phone.replace(/\D/g, '')}`;

export const money = (value: unknown) => {
  const n = Number(value);
  return Number.isFinite(n) ? `GH₵${n.toLocaleString('en-GH', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 })}` : '—';
};

/** Where a note came from, in the admin's words. */
export const SOURCE_LABEL: Record<string, string> = {
  admin: 'Taught by you',
  training: 'Your answer',
  learned: 'Learned from chats',
  suggested: 'Waiting for review',
  insight: 'From your sales'
};
