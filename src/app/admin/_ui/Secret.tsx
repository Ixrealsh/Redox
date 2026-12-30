'use client';

import { useState, type ComponentProps } from 'react';
import styles from './Door.module.css';
import { EyeIcon, EyeOffIcon } from './icons';
import { ui } from './kit';

/** A password box with an eye, so nobody has to guess what they typed. */
export function Secret(props: Omit<ComponentProps<'input'>, 'type' | 'className'>) {
  const [open, setOpen] = useState(false);
  return (
    <div className={styles.secret}>
      <input {...props} autoCapitalize="none" className={ui.input} spellCheck={false} type={open ? 'text' : 'password'} />
      <button aria-label={open ? 'Hide password' : 'Show password'} aria-pressed={open} onClick={() => setOpen(!open)} type="button">{open ? <EyeOffIcon /> : <EyeIcon />}</button>
    </div>
  );
}
