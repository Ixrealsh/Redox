'use client';

import Image from 'next/image';
import { useEffect, useState } from 'react';
import { CheckIcon } from '@/components/ui/Icons';
import { passwordProblem } from '@/lib/staff-rules';
import { call } from '../_ui/call';
import styles from '../_ui/Door.module.css';
import { cx, Field, ui } from '../_ui/kit';
import { Secret } from '../_ui/Secret';

type Link = { kind: 'join' | 'reset'; emailHint: string; job: string };

export function Join() {
  const [secret, setSecret] = useState('');
  const [link, setLink] = useState<Link | null>(null);
  const [dead, setDead] = useState('');
  const [form, setForm] = useState({ email: '', name: '', phone: '', password: '' });
  const [wrong, setWrong] = useState<{ field?: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    const read = () => {
      const value = window.location.hash.slice(1);
      setSecret(value);
      setDead('');
      setLink(null);
      call<Link>('/api/admin/join', 'POST', { action: 'check', secret: value }).then(setLink, (error: Error) => setDead(error.message));
    };
    read();
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, []);

  const set = (key: keyof typeof form) => (event: { target: { value: string } }) => {
    setForm((current) => ({ ...current, [key]: event.target.value }));
    setWrong(null);
  };
  const joining = link?.kind === 'join';
  const weak = form.password.length >= 8 ? passwordProblem(form.password, { email: form.email, name: form.name }) : null;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setWrong(null);
    try {
      await call('/api/admin/join', 'POST', { action: 'accept', secret, ...form });
      // The link is used up; take it out of the address and the history too.
      window.history.replaceState(null, '', '/admin/join');
      setDone(true);
    } catch (error) {
      const { message, data } = error as Error & { data?: { field?: string } };
      if (!data?.field && /no longer works/.test(message)) setDead(message);
      else setWrong({ field: data?.field, text: message });
    } finally {
      setBusy(false);
    }
  };
  const issue = (field: string) => (wrong?.field === field ? wrong.text : null);

  return (
    <div className={styles.door}>
      <div className={styles.card}>
        <div className={styles.head}>
          <Image alt="REDOXDESIGNX" height={56} priority src="/icon1?brand=2" unoptimized width={56} />
          <h1>{dead ? 'Link not working' : done ? 'All set' : link ? (joining ? 'Join the Redox team' : 'Choose a new password') : 'One moment…'}</h1>
          {link && !done && !dead && <p>{joining ? <>You were invited to work on: <b style={{ color: 'var(--ink)' }}>{link.job}</b></> : 'Your old password stops working.'}</p>}
        </div>

        {dead ? (
          <div className={styles.panel}><p>{dead}</p></div>
        ) : done ? (
          <div className={cx(styles.panel, styles.done)}>
            <span className={styles.tick}><CheckIcon size={26} /></span>
            <p>{joining ? 'You are on the team. Sign in with your email and the password you just chose.' : 'Sign in with your new password.'}</p>
            <a className={cx(ui.btn, ui.main, ui.wide)} href="/admin/sign-in">Sign in</a>
          </div>
        ) : link ? (
          <form className={styles.panel} noValidate onSubmit={submit}>
            {wrong && !wrong.field && <p className={cx(ui.note, ui.noteBad)} role="alert">{wrong.text}</p>}
            <Field help={`The one you were invited with: ${link.emailHint}`} id="email" label="Your email" wrong={issue('email')}>
              <input autoCapitalize="none" autoComplete="username" className={ui.input} id="email" inputMode="email" onChange={set('email')} type="email" value={form.email} />
            </Field>
            {joining && (
              <>
                <Field help="It shows on everything you do in the admin." id="name" label="Your name" wrong={issue('name')}><input autoComplete="name" className={ui.input} id="name" maxLength={60} onChange={set('name')} value={form.name} /></Field>
                <Field id="phone" label="Your phone number" wrong={issue('phone')}><input autoComplete="tel" className={ui.input} id="phone" inputMode="tel" maxLength={20} onChange={set('phone')} placeholder="024 123 4567" type="tel" value={form.phone} /></Field>
              </>
            )}
            <Field help="At least 8, with letters and numbers." id="password" label={joining ? 'Choose a password' : 'New password'} wrong={issue('password') ?? weak}>
              <Secret autoComplete="new-password" id="password" maxLength={200} onChange={set('password')} value={form.password} />
            </Field>
            <button className={cx(ui.btn, ui.main, ui.wide)} disabled={busy || !form.email || !form.password || (joining && (!form.name || !form.phone))} type="submit">{busy ? 'Saving…' : joining ? 'Join the team' : 'Save my new password'}</button>
          </form>
        ) : null}
        {!dead && !done && <p className={styles.under}>This link is only for you. Don’t share it.</p>}
      </div>
    </div>
  );
}
