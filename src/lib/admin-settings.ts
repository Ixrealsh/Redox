/** Texts and alerts: what goes out, to whom, and how much. Shared by the Settings screen and the server. */

/** Off, the main admin only, or everyone on the team whose job it is. */
export type Audience = 'off' | 'owner' | 'team';

export interface ShopSettings {
  /** The one switch that stops every SMS. */
  smsMaster: boolean;
  /** To the customer: "Order confirmed". */
  smsConfirmed: boolean;
  /** To the customer: sent, or ready to collect. */
  smsSent: boolean;
  /** A text to the shop for each paid website order. */
  smsTeam: Audience;
  /** Most texts in one day, bulk texts included. 0: no limit. */
  smsDailyLimit: number;
  /** Phone alerts. Free, unlike texts. */
  alertPaid: Audience;
  alertApprove: Audience;
  alertTeam: Audience;
}

/** Exactly how the shop worked before these settings existed; alerts start with the main admin only. */
export const DEFAULT_SETTINGS: ShopSettings = {
  smsMaster: true,
  smsConfirmed: true,
  smsSent: true,
  smsTeam: 'owner',
  smsDailyLimit: 0,
  alertPaid: 'owner',
  alertApprove: 'owner',
  alertTeam: 'owner'
};

export const MAX_DAILY_LIMIT = 20_000;

const audience = (value: unknown, fallback: Audience): Audience => (value === 'off' || value === 'owner' || value === 'team' ? value : fallback);
const flag = (value: unknown, fallback: boolean): boolean => (typeof value === 'boolean' ? value : fallback);

export function cleanSettings(input: unknown, base: ShopSettings = DEFAULT_SETTINGS): ShopSettings {
  const value = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const limit = Number(value.smsDailyLimit ?? base.smsDailyLimit);
  return {
    smsMaster: flag(value.smsMaster, base.smsMaster),
    smsConfirmed: flag(value.smsConfirmed, base.smsConfirmed),
    smsSent: flag(value.smsSent, base.smsSent),
    smsTeam: audience(value.smsTeam, base.smsTeam),
    smsDailyLimit: Number.isFinite(limit) ? Math.min(Math.max(Math.trunc(limit), 0), MAX_DAILY_LIMIT) : base.smsDailyLimit,
    alertPaid: audience(value.alertPaid, base.alertPaid),
    alertApprove: audience(value.alertApprove, base.alertApprove),
    // Joining and signing in is the main admin's business alone.
    alertTeam: value.alertTeam === 'off' ? 'off' : value.alertTeam === 'owner' ? 'owner' : base.alertTeam === 'off' ? 'off' : 'owner'
  };
}

/** What a text is for, so each kind can be switched off and counted. */
export type SmsKind = 'confirmed' | 'sent' | 'team' | 'bulk';
export const SMS_KIND_LABEL: Record<SmsKind, string> = { confirmed: 'Order confirmed', sent: 'Order sent', team: 'To the team', bulk: 'Text customers' };

export function smsAllowed(settings: ShopSettings, kind: SmsKind): boolean {
  if (!settings.smsMaster) return false;
  if (kind === 'confirmed') return settings.smsConfirmed;
  if (kind === 'sent') return settings.smsSent;
  if (kind === 'team') return settings.smsTeam !== 'off';
  return true;
}

export interface SmsUsage {
  today: number;
  month: number;
  byKind: Partial<Record<SmsKind, number>>;
}
