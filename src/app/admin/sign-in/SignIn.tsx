'use client';

import Image from 'next/image';
import { useState } from 'react';
import { call } from '../_ui/call';
import styles from '../_ui/Door.module.css';
import { cx, Field, ui } from '../_ui/kit';
import { Secret } from '../_ui/Secret';

export function SignIn({ next }: { next: string }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [wrong, setWrong] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setWrong('');
    try {
      await call('/api/admin/login', 'POST', { email, password });
      window.location.assign(next);
    } catch (error) {
      setWrong((error as Error).message);
      setBusy(false);
    }
  };

  return (
    <div className={styles.door}>
      <div className={styles.card}>
        <div className={styles.head}>
          <Image alt="REDOXDESIGNX" height={56} priority src="/icon1?brand=2" unoptimized width={56} />
          <h1>Sign in</h1>
          <p>For the Redox team only.</p>
        </div>
        <form className={styles.panel} onSubmit={submit}>
          {wrong && <p className={cx(ui.note, ui.noteBad)} role="alert">{wrong}</p>}
          <Field id="email" label="Email"><input autoCapitalize="none" autoComplete="username" className={ui.input} id="email" inputMode="email" onChange={(event) => setEmail(event.target.value)} required type="email" value={email} /></Field>
          <Field id="password" label="Password"><Secret autoComplete="current-password" id="password" onChange={(event) => setPassword(event.target.value)} required value={password} /></Field>
          <button className={cx(ui.btn, ui.main, ui.wide)} disabled={busy} type="submit">{busy ? 'Signing in…' : 'Sign in'}</button>
        </form>
        <p className={styles.under}>Forgot your password? Ask the main admin for a new link.</p>
      </div>
    </div>
  );
}
