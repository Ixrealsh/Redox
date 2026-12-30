import crypto from 'node:crypto';
import { isDbConfigured, sql } from '@/lib/db';
import { cleanPermissions, type Permission, type Staff } from '@/lib/staff-permissions';
import { hashSecret, newSecret } from '@/lib/staff-password';
import { INVITE_HOURS, INVITE_MAX_WRONG } from '@/lib/staff-rules';

/**
 * The people who run the shop: who they are, what they may do, the links that
 * let them in and the devices they are signed in on.
 *
 * Secrets never touch the database. A sign-in cookie or an invite link is a
 * random 256-bit value and only its SHA-256 is kept, so a copy of the database
 * lets nobody in.
 */

/** Signed out after this long without opening the admin… */
const SESSION_IDLE_DAYS = 7;
/** …and after this long whatever happens. */
export const SESSION_DAYS = 30;
export const OWNER_ID = 'owner';
/** What the main admin is called until they type their own name. */
export const OWNER_NAME = 'Main admin';

const SCHEMA = 'admin_team_v1';
const TOURS_SCHEMA = 'admin_team_v2_tours';
let schemaPromise: Promise<void> | null = null;

/** Creates the team tables the first time. One quick look afterwards. */
export function ensureStaffTables(): Promise<void> {
  if (!isDbConfigured) return Promise.reject(new Error('The database is not connected.'));
  schemaPromise ??= (async () => {
    await sql`CREATE TABLE IF NOT EXISTS schema_migrations (name VARCHAR(160) PRIMARY KEY, applied_at TIMESTAMP WITH TIME ZONE DEFAULT NOW())`;
    const done = await sql`SELECT name FROM schema_migrations WHERE name IN (${SCHEMA}, ${TOURS_SCHEMA})`;
    if (!done.some((row: any) => row.name === SCHEMA)) await makeTables();
    if (done.some((row: any) => row.name === TOURS_SCHEMA)) return;
    // Which page tours each person has had, so a new phone does not start them all again.
    await sql`ALTER TABLE admin_members ADD COLUMN IF NOT EXISTS tours TEXT[] NOT NULL DEFAULT '{}'`;
    await sql`INSERT INTO schema_migrations (name) VALUES (${TOURS_SCHEMA}) ON CONFLICT DO NOTHING`;
  })().catch((error) => {
    schemaPromise = null;
    throw error;
  });
  return schemaPromise;
}

async function makeTables() {
  await sql`
    CREATE TABLE IF NOT EXISTS admin_members (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      phone TEXT NOT NULL DEFAULT '',
      password_hash TEXT,
      permissions TEXT[] NOT NULL DEFAULT '{}',
      is_owner BOOLEAN NOT NULL DEFAULT FALSE,
      active BOOLEAN NOT NULL DEFAULT TRUE,
      added_by TEXT,
      created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
    )
  `;
  // One main admin, enforced by the database itself.
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS admin_members_one_owner ON admin_members (is_owner) WHERE is_owner`;
  await sql`
    CREATE TABLE IF NOT EXISTS admin_invites (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      kind TEXT NOT NULL,
      email TEXT NOT NULL,
      permissions TEXT[] NOT NULL DEFAULT '{}',
      member_id TEXT REFERENCES admin_members (id) ON DELETE CASCADE,
      created_by TEXT NOT NULL,
      created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
      expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
      used_at TIMESTAMP WITH TIME ZONE,
      cancelled_at TIMESTAMP WITH TIME ZONE,
      wrong_tries INTEGER NOT NULL DEFAULT 0
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS admin_invites_email_idx ON admin_invites (email)`;
  await sql`
    CREATE TABLE IF NOT EXISTS admin_sessions (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      member_id TEXT NOT NULL REFERENCES admin_members (id) ON DELETE CASCADE,
      device_hash TEXT NOT NULL,
      device TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
      last_seen_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
      expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
      ended_at TIMESTAMP WITH TIME ZONE
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS admin_sessions_member_idx ON admin_sessions (member_id, last_seen_at DESC)`;
  await sql`
    CREATE TABLE IF NOT EXISTS admin_tries (
      key TEXT PRIMARY KEY,
      tries INTEGER NOT NULL,
      until TIMESTAMP WITH TIME ZONE NOT NULL
    )
  `;
  await sql`INSERT INTO schema_migrations (name) VALUES (${SCHEMA}) ON CONFLICT DO NOTHING`;
}

function toStaff(row: any): Staff {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    phone: row.phone || '',
    isOwner: row.is_owner === true,
    permissions: row.is_owner ? [] : cleanPermissions(row.permissions),
    tours: row.tours ?? []
  };
}

// ── Too many tries ────────────────────────────────────────────────

/**
 * Counts a try and says whether it is allowed. Kept in the database, so opening
 * more connections or waiting for a server restart does not buy more guesses.
 */
export async function allowTry(key: string, limit: number, minutes: number): Promise<boolean> {
  await ensureStaffTables();
  const rows = await sql`
    INSERT INTO admin_tries AS t (key, tries, until) VALUES (${hashSecret(key)}, 1, NOW() + make_interval(mins => ${minutes}::INTEGER))
    ON CONFLICT (key) DO UPDATE SET
      tries = CASE WHEN t.until <= NOW() THEN 1 ELSE t.tries + 1 END,
      until = CASE WHEN t.until <= NOW() THEN EXCLUDED.until ELSE t.until END
    RETURNING tries
  `;
  return Number(rows[0]?.tries) <= limit;
}

export async function forgetTries(key: string): Promise<void> {
  await sql`DELETE FROM admin_tries WHERE key = ${hashSecret(key)} OR until < NOW() - INTERVAL '1 day'`;
}

// ── Members ───────────────────────────────────────────────────────

/** The main admin's own row, made on their first sign-in. Their password stays with Firebase. */
export async function ensureOwner(email: string): Promise<Staff> {
  await ensureStaffTables();
  const address = email.trim().toLowerCase();
  // If a worker's address becomes the main admin's, the worker's own sign-in ends.
  await sql`UPDATE admin_members SET active = FALSE, email = id || ':' || email WHERE email = ${address} AND NOT is_owner`;
  const rows = await sql`
    INSERT INTO admin_members (id, email, name, is_owner) VALUES (${OWNER_ID}, ${address}, ${OWNER_NAME}, TRUE)
    ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, active = TRUE, updated_at = NOW()
    RETURNING *
  `;
  return toStaff(rows[0]);
}

export async function findMemberForSignIn(email: string): Promise<{ staff: Staff; passwordHash: string } | null> {
  await ensureStaffTables();
  const rows = await sql`SELECT * FROM admin_members WHERE email = ${email} AND active AND NOT is_owner AND password_hash IS NOT NULL`;
  return rows[0] ? { staff: toStaff(rows[0]), passwordHash: rows[0].password_hash } : null;
}

export interface TeamMember extends Staff {
  joinedAt: string;
  addedBy: string | null;
  /** When they last opened the admin. */
  lastSeenAt: string | null;
  devices: number;
}

const iso = (value: unknown): string | null => (value ? new Date(value as string).toISOString() : null);

export async function listTeam(): Promise<TeamMember[]> {
  await ensureStaffTables();
  const rows = await sql`
    SELECT m.*, a.name AS added_by_name,
      (SELECT MAX(last_seen_at) FROM admin_sessions s WHERE s.member_id = m.id) AS seen,
      (SELECT COUNT(*)::INT FROM admin_sessions s WHERE s.member_id = m.id AND s.ended_at IS NULL AND s.expires_at > NOW()
        AND s.last_seen_at > NOW() - make_interval(days => ${SESSION_IDLE_DAYS}::INTEGER)) AS devices
    FROM admin_members m LEFT JOIN admin_members a ON a.id = m.added_by
    WHERE m.active ORDER BY m.is_owner DESC, m.created_at
  `;
  return rows.map((row: any) => ({
    ...toStaff(row), joinedAt: iso(row.created_at)!, addedBy: row.added_by_name ?? null, lastSeenAt: iso(row.seen), devices: Number(row.devices) || 0
  }));
}

/** Everyone who was ever on the team, for the names on old work. */
export async function listTeamNames(): Promise<{ id: string; name: string; active: boolean }[]> {
  await ensureStaffTables();
  const rows = await sql`SELECT id, name, active FROM admin_members ORDER BY is_owner DESC, active DESC, name`;
  return rows.map((row: any) => ({ id: row.id, name: row.name, active: row.active === true }));
}

export async function getMember(id: string): Promise<Staff | null> {
  await ensureStaffTables();
  const rows = await sql`SELECT * FROM admin_members WHERE id = ${id} AND active`;
  return rows[0] ? toStaff(rows[0]) : null;
}

export async function setMemberPermissions(id: string, permissions: Permission[]): Promise<Staff | null> {
  await ensureStaffTables();
  const rows = await sql`
    UPDATE admin_members SET permissions = ${cleanPermissions(permissions)}, updated_at = NOW()
    WHERE id = ${id} AND active AND NOT is_owner RETURNING *
  `;
  return rows[0] ? toStaff(rows[0]) : null;
}

export async function updateOwnDetails(id: string, details: { name: string; phone: string }): Promise<Staff | null> {
  const rows = await sql`UPDATE admin_members SET name = ${details.name}, phone = ${details.phone}, updated_at = NOW() WHERE id = ${id} AND active RETURNING *`;
  return rows[0] ? toStaff(rows[0]) : null;
}

/** This person has had this page's tour, on every phone they use. */
export async function markTour(id: string, tour: string): Promise<void> {
  await ensureStaffTables();
  await sql`UPDATE admin_members SET tours = array_append(tours, ${tour}::text) WHERE id = ${id} AND NOT ${tour}::text = ANY(tours)`;
}

export async function getPasswordHash(id: string): Promise<string | null> {
  const rows = await sql`SELECT password_hash FROM admin_members WHERE id = ${id} AND active`;
  return rows[0]?.password_hash ?? null;
}

/** A new password signs every other device out. */
export async function setPassword(id: string, passwordHash: string, keepSession: string): Promise<void> {
  await (sql as any).transaction([
    sql`UPDATE admin_members SET password_hash = ${passwordHash}, updated_at = NOW() WHERE id = ${id} AND NOT is_owner`,
    sql`UPDATE admin_sessions SET ended_at = NOW() WHERE member_id = ${id} AND ended_at IS NULL AND id <> ${keepSession}`,
    sql`UPDATE admin_invites SET cancelled_at = NOW() WHERE member_id = ${id} AND used_at IS NULL AND cancelled_at IS NULL`
  ]);
}

/** Off the team at once: every device is signed out and any open link stops working. Their name stays on their work. */
export async function removeMember(id: string): Promise<Staff | null> {
  await ensureStaffTables();
  const [rows] = await (sql as any).transaction([
    sql`UPDATE admin_members SET active = FALSE, password_hash = NULL, permissions = '{}', updated_at = NOW() WHERE id = ${id} AND active AND NOT is_owner RETURNING *`,
    sql`UPDATE admin_sessions SET ended_at = NOW() WHERE member_id = ${id} AND ended_at IS NULL AND member_id <> ${OWNER_ID}`,
    sql`UPDATE admin_invites SET cancelled_at = NOW() WHERE used_at IS NULL AND cancelled_at IS NULL
        AND (member_id = ${id} OR email = (SELECT email FROM admin_members WHERE id = ${id})) AND ${id} <> ${OWNER_ID}`
  ]);
  return rows[0] ? toStaff(rows[0]) : null;
}

// ── Invite and new-password links ─────────────────────────────────

export interface Invite {
  id: string;
  kind: 'join' | 'reset';
  email: string;
  permissions: Permission[];
  createdAt: string;
  expiresAt: string;
}

const toInvite = (row: any): Invite => ({
  id: row.id, kind: row.kind, email: row.email, permissions: cleanPermissions(row.permissions), createdAt: iso(row.created_at)!, expiresAt: iso(row.expires_at)!
});

/** Makes a link. Any earlier link for the same email stops working, so there is only ever one. */
export async function createInvite(input: { kind: 'join' | 'reset'; email: string; permissions: Permission[]; memberId?: string; createdBy: string }): Promise<{ invite: Invite; secret: string }> {
  await ensureStaffTables();
  const secret = newSecret();
  const [, rows] = await (sql as any).transaction([
    sql`UPDATE admin_invites SET cancelled_at = NOW() WHERE email = ${input.email} AND used_at IS NULL AND cancelled_at IS NULL`,
    sql`
      INSERT INTO admin_invites (id, token_hash, kind, email, permissions, member_id, created_by, expires_at)
      VALUES (${crypto.randomUUID()}, ${hashSecret(secret)}, ${input.kind}, ${input.email}, ${cleanPermissions(input.permissions)},
        ${input.memberId ?? null}, ${input.createdBy}, NOW() + make_interval(hours => ${INVITE_HOURS}::INTEGER))
      RETURNING *
    `
  ]);
  return { invite: toInvite(rows[0]), secret };
}

export async function isOnTeam(email: string): Promise<boolean> {
  await ensureStaffTables();
  return (await sql`SELECT 1 FROM admin_members WHERE email = ${email} AND active`).length > 0;
}

/** Links to join that nobody has used yet. */
export async function listOpenInvites(): Promise<(Invite & { expired: boolean })[]> {
  await ensureStaffTables();
  const rows = await sql`
    SELECT *, (expires_at <= NOW() OR wrong_tries >= ${INVITE_MAX_WRONG}) AS expired FROM admin_invites
    WHERE kind = 'join' AND used_at IS NULL AND cancelled_at IS NULL AND created_at > NOW() - INTERVAL '14 days'
    ORDER BY created_at DESC
  `;
  return rows.map((row: any) => ({ ...toInvite(row), expired: row.expired === true }));
}

export async function cancelInvite(id: string): Promise<Invite | null> {
  await ensureStaffTables();
  const rows = await sql`UPDATE admin_invites SET cancelled_at = NOW() WHERE id = ${id} AND used_at IS NULL AND cancelled_at IS NULL RETURNING *`;
  return rows[0] ? toInvite(rows[0]) : null;
}

/** The invite behind a link, while it still works. */
export async function findInvite(secret: string): Promise<(Invite & { memberName: string | null }) | null> {
  await ensureStaffTables();
  const rows = await sql`
    SELECT i.*, m.name AS member_name FROM admin_invites i LEFT JOIN admin_members m ON m.id = i.member_id
    WHERE i.token_hash = ${hashSecret(secret)} AND i.used_at IS NULL AND i.cancelled_at IS NULL
      AND i.expires_at > NOW() AND i.wrong_tries < ${INVITE_MAX_WRONG}
      AND (i.kind = 'join' OR m.active)
  `;
  return rows[0] ? { ...toInvite(rows[0]), memberName: rows[0].member_name ?? null } : null;
}

/** Someone typed another email on this link. After a few the link is dead. Returns the tries left. */
export async function countWrongEmail(secret: string): Promise<number> {
  const rows = await sql`UPDATE admin_invites SET wrong_tries = wrong_tries + 1 WHERE token_hash = ${hashSecret(secret)} RETURNING wrong_tries`;
  return Math.max(0, INVITE_MAX_WRONG - (Number(rows[0]?.wrong_tries) || INVITE_MAX_WRONG));
}

/**
 * Uses a link. Claiming it and saving the person are one statement, so a link
 * works exactly once even if it is opened twice at the same moment. What the
 * person may do comes from the link, never from what their browser sends.
 */
export async function acceptInvite(input: { secret: string; email: string; name: string; phone: string; passwordHash: string }): Promise<Staff | null> {
  await ensureStaffTables();
  const rows = await sql`
    WITH claimed AS (
      UPDATE admin_invites SET used_at = NOW()
      WHERE token_hash = ${hashSecret(input.secret)} AND email = ${input.email} AND kind = 'join'
        AND used_at IS NULL AND cancelled_at IS NULL AND expires_at > NOW() AND wrong_tries < ${INVITE_MAX_WRONG}
      RETURNING *
    )
    INSERT INTO admin_members AS m (id, email, name, phone, password_hash, permissions, added_by)
    SELECT ${`staff-${crypto.randomUUID()}`}, email, ${input.name}, ${input.phone}, ${input.passwordHash}, permissions, created_by FROM claimed
    ON CONFLICT (email) DO UPDATE SET
      name = EXCLUDED.name, phone = EXCLUDED.phone, password_hash = EXCLUDED.password_hash, permissions = EXCLUDED.permissions,
      added_by = EXCLUDED.added_by, active = TRUE, updated_at = NOW()
    WHERE NOT m.is_owner AND NOT m.active
    RETURNING *
  `;
  return rows[0] ? toStaff(rows[0]) : null;
}

/** Uses a new-password link: the old password and every open device stop working. */
export async function acceptReset(input: { secret: string; email: string; passwordHash: string }): Promise<Staff | null> {
  await ensureStaffTables();
  const rows = await sql`
    WITH claimed AS (
      UPDATE admin_invites SET used_at = NOW()
      WHERE token_hash = ${hashSecret(input.secret)} AND email = ${input.email} AND kind = 'reset'
        AND used_at IS NULL AND cancelled_at IS NULL AND expires_at > NOW() AND wrong_tries < ${INVITE_MAX_WRONG}
      RETURNING member_id
    ), signed_out AS (
      UPDATE admin_sessions SET ended_at = NOW() WHERE ended_at IS NULL AND member_id IN (SELECT member_id FROM claimed)
    )
    UPDATE admin_members SET password_hash = ${input.passwordHash}, updated_at = NOW()
    WHERE id IN (SELECT member_id FROM claimed) AND active AND NOT is_owner
    RETURNING *
  `;
  return rows[0] ? toStaff(rows[0]) : null;
}

// ── Sessions ──────────────────────────────────────────────────────

export interface Device {
  id: string;
  device: string;
  since: string;
  lastSeenAt: string;
}

/** Signs a device in. Says whether this person used the device before. */
export async function startSession(memberId: string, device: { secret: string; name: string }): Promise<{ secret: string; newDevice: boolean }> {
  const secret = newSecret();
  const deviceHash = hashSecret(device.secret);
  const [known] = await (sql as any).transaction([
    sql`SELECT 1 FROM admin_sessions WHERE member_id = ${memberId} AND device_hash = ${deviceHash} LIMIT 1`,
    sql`UPDATE admin_sessions SET ended_at = NOW() WHERE member_id = ${memberId} AND device_hash = ${deviceHash} AND ended_at IS NULL`,
    sql`
      INSERT INTO admin_sessions (id, token_hash, member_id, device_hash, device, expires_at)
      VALUES (${crypto.randomUUID()}, ${hashSecret(secret)}, ${memberId}, ${deviceHash}, ${device.name.slice(0, 80)}, NOW() + make_interval(days => ${SESSION_DAYS}::INTEGER))
    `,
    sql`DELETE FROM admin_sessions WHERE last_seen_at < NOW() - INTERVAL '180 days'`
  ]);
  return { secret, newDevice: known.length === 0 };
}

/** Who a sign-in cookie belongs to right now, asked fresh every time: a removed person or a changed switch counts at once. */
export async function findSession(secret: string, ownerEmail: string): Promise<{ staff: Staff; sessionId: string } | null> {
  const read = () => sql`
    SELECT m.*, s.id AS session_id, s.last_seen_at < NOW() - INTERVAL '5 minutes' AS stale
    FROM admin_sessions s JOIN admin_members m ON m.id = s.member_id
    WHERE s.token_hash = ${hashSecret(secret)} AND s.ended_at IS NULL AND s.expires_at > NOW()
      AND s.last_seen_at > NOW() - make_interval(days => ${SESSION_IDLE_DAYS}::INTEGER) AND m.active
      AND (NOT m.is_owner OR m.email = ${ownerEmail.trim().toLowerCase()})
  `;
  let rows: any[];
  try {
    rows = await read();
  } catch (error: any) {
    // 42P01: the team tables do not exist yet, so nobody can be signed in.
    if (error?.code === '42P01') return null;
    throw error;
  }
  const row = rows[0];
  if (!row) return null;
  if (row.stale) await sql`UPDATE admin_sessions SET last_seen_at = NOW() WHERE id = ${row.session_id}`;
  return { staff: toStaff(row), sessionId: row.session_id };
}

export async function endSession(secret: string): Promise<void> {
  await sql`UPDATE admin_sessions SET ended_at = NOW() WHERE token_hash = ${hashSecret(secret)} AND ended_at IS NULL`;
}

/** Signs a person out of every device, or of all but the one they are using. */
export async function endAllSessions(memberId: string, except = ''): Promise<number> {
  const rows = await sql`UPDATE admin_sessions SET ended_at = NOW() WHERE member_id = ${memberId} AND ended_at IS NULL AND id <> ${except} RETURNING id`;
  return rows.length;
}

export async function listDevices(memberId: string): Promise<Device[]> {
  const rows = await sql`
    SELECT id, device, created_at, last_seen_at FROM admin_sessions
    WHERE member_id = ${memberId} AND ended_at IS NULL AND expires_at > NOW() AND last_seen_at > NOW() - make_interval(days => ${SESSION_IDLE_DAYS}::INTEGER)
    ORDER BY last_seen_at DESC
  `;
  return rows.map((row: any) => ({ id: row.id, device: row.device || 'Unknown device', since: iso(row.created_at)!, lastSeenAt: iso(row.last_seen_at)! }));
}
