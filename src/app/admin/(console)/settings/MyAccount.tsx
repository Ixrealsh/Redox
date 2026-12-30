'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { Device } from '@/lib/staff-db';
import type { Staff } from '@/lib/staff-permissions';
import { passwordProblem } from '@/lib/staff-rules';
import { AdminInstallButton } from '../../AdminInstall';
import { call } from '../../_ui/call';
import { Block, cx, Field, ui, when } from '../../_ui/kit';
import { Secret } from '../../_ui/Secret';
import { Sheet } from '../../_ui/Sheet';
import { toast } from '../../_ui/toast';
import { PhoneAlerts } from './PhoneAlerts';

export function MyAccount({ staff, devices, here, getsAlerts }: { staff: Staff; devices: Device[]; here: string; getsAlerts: boolean }) {
  const router = useRouter();
  const [name, setName] = useState(staff.name);
  const [phone, setPhone] = useState(staff.phone);
  const [busy, setBusy] = useState(false);
  const [changing, setChanging] = useState(false);
  const changed = name.trim() !== staff.name || phone.trim() !== staff.phone;
  const others = devices.filter((device) => device.id !== here);

  const run = async (body: Record<string, unknown>, done: string) => {
    setBusy(true);
    try {
      await call('/api/admin/me', 'PATCH', body);
      toast.ok(done);
      router.refresh();
      return true;
    } catch (error) {
      toast.bad(error);
      return false;
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Block title="Alerts on this phone" tour="this-phone"><PhoneAlerts getsAlerts={getsAlerts} /></Block>
      <Block title="You">
        <div className={ui.form}>
          <div className={ui.pair}>
            <Field help="Shows on everything you do." id="my-name" label="Your name"><input autoComplete="name" className={ui.input} id="my-name" maxLength={60} onChange={(event) => setName(event.target.value)} value={name} /></Field>
            <Field id="my-phone" label="Your phone"><input autoComplete="tel" className={ui.input} id="my-phone" inputMode="tel" maxLength={20} onChange={(event) => setPhone(event.target.value)} type="tel" value={phone} /></Field>
          </div>
          {changed && <button className={cx(ui.btn, ui.main)} disabled={busy} onClick={() => run({ action: 'details', name, phone }, 'Saved')} type="button">Save</button>}
          <p className={ui.help}>You sign in with {staff.email}{staff.isOwner ? '. Your password is kept by Firebase.' : '.'}</p>
          <div className={ui.buttons}>
            {!staff.isOwner && <button className={cx(ui.btn, ui.quiet)} onClick={() => setChanging(true)} type="button">Change password</button>}
            <AdminInstallButton />
          </div>
        </div>
      </Block>
      <Block action={others.length > 0 && <button className={cx(ui.btn, ui.quiet, ui.small)} disabled={busy} onClick={() => run({ action: 'sign-out-others' }, 'Signed out everywhere else')} type="button">Sign out the others</button>} hint="Something here you don’t know? Sign it out." title="Where you are signed in">
        <ul className={ui.rows}>
          {devices.map((device) => (
            <li key={device.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '10px 0' }}>
              <span><span className={ui.rowTitle}>{device.device}</span><span className={ui.rowText} suppressHydrationWarning>Last used {when(device.lastSeenAt).replace(/^T/, 't').replace(/^Y/, 'y')}</span></span>
              {device.id === here && <span className={ui.tag}>This one</span>}
            </li>
          ))}
        </ul>
      </Block>
      {changing && <PasswordSheet onClose={() => setChanging(false)} onSave={(current, next) => run({ action: 'password', current, next }, 'New password saved. Other devices are signed out.')} staff={staff} />}
    </>
  );
}

function PasswordSheet({ staff, onSave, onClose }: { staff: Staff; onSave: (current: string, next: string) => Promise<boolean>; onClose: () => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [busy, setBusy] = useState(false);
  const weak = next.length >= 8 ? passwordProblem(next, staff) : null;
  return (
    <Sheet footer={<button className={cx(ui.btn, ui.main)} disabled={busy || !current || next.length < 8 || Boolean(weak)} onClick={async () => { setBusy(true); if (await onSave(current, next)) onClose(); else setBusy(false); }} type="button">{busy ? 'Saving…' : 'Save new password'}</button>} onClose={onClose} title="Change password">
      <div className={ui.form}>
        <Field id="current" label="Password you use now"><Secret autoComplete="current-password" id="current" onChange={(event) => setCurrent(event.target.value)} value={current} /></Field>
        <Field help="At least 8, with letters and numbers." id="next" label="New password" wrong={weak}><Secret autoComplete="new-password" id="next" onChange={(event) => setNext(event.target.value)} value={next} /></Field>
      </div>
    </Sheet>
  );
}
