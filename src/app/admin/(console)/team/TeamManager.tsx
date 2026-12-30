'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { CheckIcon, CopyIcon, PlusIcon, WhatsappIcon } from '@/components/ui/Icons';
import type { Invite, TeamMember } from '@/lib/staff-db';
import { jobFor, jobLabel, JOBS, PERMISSION_GROUPS, PERMISSIONS, roleLabel, togglePermission, type Permission } from '@/lib/staff-permissions';
import { isEmail } from '@/lib/staff-rules';
import { call } from '../../_ui/call';
import { cx, Face, Field, ui, when } from '../../_ui/kit';
import { Sheet, useAsk } from '../../_ui/Sheet';
import { toast } from '../../_ui/toast';

type MadeLink = { link: string; hours: number; name: string; reset?: boolean };

export function TeamManager({ team, invites }: { team: TeamMember[]; invites: (Invite & { expired: boolean })[] }) {
  const router = useRouter();
  const { ask, sheet } = useAsk();
  const [inviting, setInviting] = useState<{ email: string; permissions: Permission[] } | null>(null);
  const [open, setOpen] = useState<TeamMember | null>(null);
  const [made, setMade] = useState<MadeLink | null>(null);
  const [now] = useState(() => new Date());

  const askCancel = (invite: Invite) => ask({
    title: 'Cancel this invite?', body: <p>The link for {invite.email} stops working at once.</p>, yes: 'Cancel invite', danger: true,
    run: () => call(`/api/admin/team/invites?id=${invite.id}`, 'DELETE').then(() => { toast.ok('Invite cancelled'); router.refresh(); }, toast.bad)
  });

  return (
    <>
      <ul className={cx(ui.panel, ui.rows, ui.mt)}>
        {team.map((person) => {
          const inside = (
            <>
              <Face name={person.name} />
              <span className={ui.rowMain}>
                <span className={ui.rowTitle}>{person.name}{person.isOwner && <span style={{ color: 'var(--ink-2)', fontWeight: 450 }}> (you)</span>}</span>
                <span className={ui.rowText}>{person.isOwner ? person.email : person.lastSeenAt ? `Last here: ${when(person.lastSeenAt, now)}` : 'Has not signed in yet'}</span>
              </span>
              <span className={ui.tag}>{roleLabel(person)}</span>
            </>
          );
          return <li key={person.id}>{person.isOwner ? <div className={ui.row}>{inside}</div> : <button className={ui.row} data-tour="person" onClick={() => setOpen(person)} type="button">{inside}</button>}</li>;
        })}
      </ul>
      <button className={cx(ui.btn, ui.main, ui.mt)} data-tour="invite" onClick={() => setInviting({ email: '', permissions: JOBS[0]!.permissions })} type="button"><PlusIcon size={16} />Invite someone</button>

      {invites.length > 0 && (
        <section aria-labelledby="invites" className={ui.mt2}>
          <div className={ui.sectionTitle}><h2 id="invites">Invited, not joined yet</h2></div>
          <ul className={cx(ui.panel, ui.rows)}>
            {invites.map((invite) => (
              <li className={ui.row} key={invite.id} style={{ flexWrap: 'wrap' }}>
                <span className={ui.rowMain} style={{ flexBasis: 180 }}>
                  <span className={ui.rowTitle}>{invite.email}</span>
                  <span className={ui.rowText}>{jobLabel(invite.permissions)} · {invite.expired ? <span className={ui.problem}>link ended</span> : `link works until ${when(invite.expiresAt, now).replace(/^Today/, 'today').replace(/^(\d)/, '$1')}`}</span>
                </span>
                <span className={ui.buttons}>
                  <button className={cx(ui.btn, ui.quiet, ui.small)} onClick={() => setInviting({ email: invite.email, permissions: invite.permissions })} type="button">New link</button>
                  <button className={cx(ui.btn, ui.quiet, ui.small, ui.risky)} onClick={() => askCancel(invite)} type="button">Cancel</button>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {inviting && <InviteSheet onClose={() => setInviting(null)} onMade={(link) => { setInviting(null); setMade(link); router.refresh(); }} start={inviting} />}
      {open && <PersonSheet ask={ask} key={open.id} onClose={() => setOpen(null)} onLink={(link) => { setOpen(null); setMade(link); }} person={open} />}
      {made && <LinkSheet made={made} onClose={() => setMade(null)} />}
      {sheet}
    </>
  );
}

/** Pick a job, and only if needed, open the single switches. */
function AccessPicker({ value, onChange, open: first = false }: { value: Permission[]; onChange: (next: Permission[]) => void; open?: boolean }) {
  const job = jobFor(value);
  const [open, setOpen] = useState(first || job === 'custom');
  return (
    <div className={ui.stack}>
      <div aria-label="Job" className={ui.choices} role="radiogroup">
        {JOBS.map((entry) => (
          <button aria-checked={job === entry.key} className={cx(ui.choice, job === entry.key && ui.choiceOn)} key={entry.key} onClick={() => onChange(entry.permissions)} role="radio" type="button">
            <span aria-hidden="true" className={ui.radio}>{job === entry.key && <CheckIcon size={11} />}</span>
            <span><b>{entry.label}</b><small>{entry.hint}</small></span>
          </button>
        ))}
      </div>
      {!open ? (
        <button className={cx(ui.btn, ui.quiet)} onClick={() => setOpen(true)} type="button">Choose one by one</button>
      ) : PERMISSION_GROUPS.map((group) => (
        <div key={group}>
          <p className={ui.label}>{group}</p>
          {PERMISSIONS.filter((entry) => entry.group === group).map((entry) => (
            <button aria-checked={value.includes(entry.key)} className={ui.switchRow} key={entry.key} onClick={() => onChange(togglePermission(value, entry.key))} role="switch" type="button">
              <span className={ui.switchText}><b>{entry.label}</b><small>{entry.hint}</small></span><span aria-hidden="true" className={ui.switch} />
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

function InviteSheet({ start, onClose, onMade }: { start: { email: string; permissions: Permission[] }; onClose: () => void; onMade: (link: MadeLink) => void }) {
  const [email, setEmail] = useState(start.email);
  const [permissions, setPermissions] = useState(start.permissions);
  const [busy, setBusy] = useState(false);
  const make = async () => {
    setBusy(true);
    try {
      const { link, hours } = await call<{ link: string; hours: number }>('/api/admin/team/invites', 'POST', { email, permissions });
      onMade({ link, hours, name: email.trim() });
    } catch (error) {
      toast.bad(error);
      setBusy(false);
    }
  };
  return (
    <Sheet footer={<button className={cx(ui.btn, ui.main)} disabled={busy || !isEmail(email.trim().toLowerCase()) || !permissions.length} onClick={make} type="button">{busy ? 'Making the link…' : 'Make the link'}</button>} onClose={onClose} title="Invite someone">
      <div className={ui.form}>
        <Field help="Only this email can use the link." id="invite-email" label="Their email"><input autoCapitalize="none" autoComplete="off" className={ui.input} id="invite-email" inputMode="email" onChange={(event) => setEmail(event.target.value)} placeholder="name@gmail.com" type="email" value={email} /></Field>
        <div className={ui.field}><p className={ui.label}>What will they do?</p><AccessPicker onChange={setPermissions} value={permissions} /></div>
      </div>
    </Sheet>
  );
}

/** Shown once. The link itself is never stored, so losing it means making a new one. */
function LinkSheet({ made, onClose }: { made: MadeLink; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const words = made.reset
    ? `Choose your new REDOX admin password here. The link works once, for ${made.hours} hours:\n${made.link}`
    : `You are invited to the REDOX team. Open this link and set up your account with ${made.name}. It works once, for ${made.hours} hours:\n${made.link}`;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(made.link);
      setCopied(true);
    } catch {
      toast.bad('Could not copy. Press and hold the link instead.');
    }
  };
  return (
    <Sheet
      footer={<>
        <button className={cx(ui.btn, ui.main)} onClick={copy} type="button">{copied ? <><CheckIcon size={16} />Copied</> : <><CopyIcon size={18} />Copy the link</>}</button>
        <a className={cx(ui.btn, ui.quiet)} href={`https://wa.me/?text=${encodeURIComponent(words)}`} rel="noopener noreferrer" target="_blank"><WhatsappIcon color="#1fa855" size={20} />Send on WhatsApp</a>
      </>}
      onClose={onClose}
      title={made.reset ? 'New-password link' : 'The invite is ready'}
    >
      <div className={ui.stack}>
        <p>Send this link to <b>{made.name}</b>. It works once, for {made.hours} hours.</p>
        <p className={ui.note} style={{ overflowWrap: 'anywhere', userSelect: 'all' }}>{made.link}</p>
        <p className={ui.help}>You see it only now. If it gets lost, make a new one and this one stops working.</p>
      </div>
    </Sheet>
  );
}

function PersonSheet({ person, onClose, onLink, ask }: { person: TeamMember; onClose: () => void; onLink: (link: MadeLink) => void; ask: ReturnType<typeof useAsk>['ask'] }) {
  const router = useRouter();
  const [permissions, setPermissions] = useState(person.permissions);
  const [busy, setBusy] = useState(false);
  const changed = permissions.join() !== person.permissions.join();
  const url = `/api/admin/team/${encodeURIComponent(person.id)}`;

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
      router.refresh();
    } catch (error) {
      toast.bad(error);
    } finally {
      setBusy(false);
    }
  };
  const save = () => run(async () => { await call(url, 'PATCH', { permissions }); toast.ok('Saved. It counts from now.'); onClose(); });
  const newPassword = () => run(async () => {
    const { link, hours } = await call<{ link: string; hours: number }>(url, 'POST', { action: 'new-password' });
    onLink({ link, hours, name: person.name, reset: true });
  });
  const askSignOut = () => {
    onClose();
    ask({ title: `Sign ${person.name} out?`, body: <p>They are signed out on every phone and computer. They can sign in again with their password.</p>, yes: 'Sign out', run: () => call(url, 'POST', { action: 'sign-out' }).then(() => { toast.ok('Signed out everywhere'); router.refresh(); }, toast.bad) });
  };
  const askRemove = () => {
    onClose();
    ask({ title: `Take ${person.name} off the team?`, body: <p>They are locked out at once, on every device. Their name stays on the work they did.</p>, yes: 'Take off the team', danger: true, run: () => call(url, 'DELETE').then(() => { toast.ok(`${person.name} is off the team`); router.refresh(); }, toast.bad) });
  };

  return (
    <Sheet footer={changed ? <button className={cx(ui.btn, ui.main)} disabled={busy || !permissions.length} onClick={save} type="button">{busy ? 'Saving…' : 'Save'}</button> : undefined} onClose={onClose} title={person.name}>
      <div className={ui.stack}>
        <p style={{ color: 'var(--ink-2)' }}><a className={ui.link} href={`tel:${person.phone}`}>{person.phone}</a> · {person.email}<br />Joined {when(person.joinedAt)}{person.addedBy && `, invited by ${person.addedBy}`}</p>
        <AccessPicker onChange={setPermissions} value={permissions} />
        <div className={ui.grid1}>
          <button className={cx(ui.btn, ui.quiet)} disabled={busy} onClick={newPassword} type="button">Make a new-password link</button>
          {person.devices > 0 && <button className={cx(ui.btn, ui.quiet)} disabled={busy} onClick={askSignOut} type="button">Sign out everywhere ({person.devices})</button>}
          <button className={cx(ui.btn, ui.quiet, ui.risky)} disabled={busy} onClick={askRemove} type="button">Take off the team</button>
        </div>
      </div>
    </Sheet>
  );
}
