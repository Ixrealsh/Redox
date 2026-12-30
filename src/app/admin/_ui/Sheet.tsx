'use client';

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { XIcon } from '@/components/ui/Icons';
import ui from './ui.module.css';

let open = 0;
/** Holds the page still behind an open sheet. */
function lockPage() {
  const root = document.documentElement;
  if (open++ === 0) {
    root.style.setProperty('--gutter', `${window.innerWidth - root.clientWidth}px`);
    root.style.overflow = 'hidden';
    root.style.paddingRight = 'var(--gutter)';
  }
  return () => {
    if (--open > 0) return;
    root.style.overflow = '';
    root.style.paddingRight = '';
  };
}

/**
 * Slides up from the bottom on phones, a small window on computers. The
 * browser's own dialog, so the keyboard stays inside it and Esc or the phone's
 * Back button closes it.
 */
export function Sheet({ title, onClose, children, footer, wide = false }: { title: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();

  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    const unlock = lockPage();
    return () => {
      dialog.close();
      unlock();
    };
  }, []);

  return (
    <dialog
      aria-labelledby={id}
      className={`${ui.sheet} ${wide ? ui.sheetWide : ''}`}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onPointerDown={(event) => { if (event.target === event.currentTarget) onClose(); }}
      ref={ref}
    >
      <header className={ui.sheetHead}>
        {/* Focus starts on the title, so opening a sheet never throws the keyboard up on a phone. */}
        <h2 autoFocus id={id} tabIndex={-1}>{title}</h2>
        <button aria-label="Close" className={ui.icon} onClick={onClose} type="button"><XIcon size={21} /></button>
      </header>
      <div className={ui.sheetBody}>{children}</div>
      {footer && <footer className={ui.sheetFoot}>{footer}</footer>}
    </dialog>
  );
}

type Question = { title: string; body?: ReactNode; yes: string; no?: string; danger?: boolean; run: () => Promise<unknown> | void };

/** Says what is about to happen and waits for a yes. `ask` opens it; put `sheet` anywhere on the page. */
export function useAsk() {
  const [question, setQuestion] = useState<Question | null>(null);
  const [busy, setBusy] = useState(false);
  const go = async () => {
    if (!question || busy) return;
    setBusy(true);
    try {
      await question.run();
      setQuestion(null);
    } finally {
      setBusy(false);
    }
  };
  const sheet = question && (
    <Sheet
      footer={
        <div className={`${ui.grid1} ${ui.sheetFoot2}`}>
          <button className={`${ui.btn} ${ui.quiet}`} disabled={busy} onClick={() => setQuestion(null)} type="button">{question.no ?? 'Go back'}</button>
          <button className={`${ui.btn} ${question.danger ? ui.danger : ui.main}`} disabled={busy} onClick={go} type="button">{busy ? 'Please wait…' : question.yes}</button>
        </div>
      }
      onClose={() => { if (!busy) setQuestion(null); }}
      title={question.title}
    >
      <div className={ui.stack} style={{ color: 'var(--ink-2)' }}>{question.body}</div>
    </Sheet>
  );
  return { ask: useCallback((next: Question) => setQuestion(next), []), sheet };
}
