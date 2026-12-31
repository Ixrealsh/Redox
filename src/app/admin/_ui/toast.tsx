'use client';

import { useEffect, useRef, useSyncExternalStore } from 'react';
import { CheckIcon, XIcon } from '@/components/ui/Icons';
import ui from './ui.module.css';

type Toast = { id: number; text: string; bad: boolean; action?: { label: string; run: () => void } };

let list: Toast[] = [];
let next = 1;
const listeners = new Set<() => void>();
const publish = (toasts: Toast[]) => {
  list = toasts;
  listeners.forEach((listener) => listener());
};
const close = (id: number) => publish(list.filter((toast) => toast.id !== id));

function show(text: string, bad: boolean, action?: Toast['action']) {
  const id = next++;
  publish([...list.filter((toast) => toast.text !== text).slice(-2), { id, text, bad, action }]);
  window.setTimeout(() => close(id), action ? 9000 : bad ? 7000 : 3500);
}

/** A short message at the bottom of the screen: `toast.ok('Saved')`. */
export const toast = {
  ok: (text: string, action?: Toast['action']) => show(text, false, action),
  bad: (error: unknown) => show(error instanceof Error ? error.message : String(error), true),
  /** What went wrong before does not matter any more. */
  clear: () => publish([])
};

const NONE: Toast[] = [];

export function Toasts() {
  const toasts = useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => list, () => NONE);
  const box = useRef<HTMLDivElement>(null);
  // Closed and opened again for each message: the last one opened lies on top, also over a sheet.
  useEffect(() => {
    const element = box.current;
    if (!toasts.length || !element?.showPopover) return;
    element.showPopover();
    return () => element.hidePopover();
  }, [toasts]);
  return (
    <div className={ui.toasts} popover="manual" ref={box} role="status">
      {toasts.map(({ id, text, bad, action }) => (
        <div className={`${ui.toast} ${bad ? ui.toastBad : ''}`} key={id}>
          {!bad && <CheckIcon size={17} />}
          <span>{text}</span>
          {action && <button onClick={() => { close(id); action.run(); }} type="button">{action.label}</button>}
          {bad && <button aria-label="Close" onClick={() => close(id)} type="button"><XIcon size={16} /></button>}
        </div>
      ))}
    </div>
  );
}
