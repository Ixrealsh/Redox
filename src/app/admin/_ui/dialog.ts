'use client';

import { useEffect, type RefObject } from 'react';

let open = 0;
/** Holds the page still behind an open pop-up. */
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

/** Opens the browser's own dialog over the page for as long as the pop-up is there. */
export function useDialog(ref: RefObject<HTMLDialogElement | null>) {
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    const unlock = lockPage();
    return () => {
      dialog.close();
      unlock();
    };
  }, [ref]);
}

/** Less than this and a pop-up scrolls as one piece: a small phone on its side, or any phone typing on its side. */
const SHORT = 300;
/** Anything smaller is the browser's own bars moving, not a keyboard. */
const KEYBOARD = 140;

/**
 * A phone's keyboard lies over the page without telling it, and would cover the
 * button at the end of a pop-up. This marks the page with what can still be
 * seen, and the styles keep pop-ups and messages inside that.
 */
export function useRoomAboveKeyboard() {
  useEffect(() => {
    const view = window.visualViewport;
    if (!view) return;
    const root = document.documentElement;
    let typing = false;
    const look = () => {
      const zoomed = view.scale > 1.1;
      root.toggleAttribute('data-short', !zoomed && view.height < SHORT);
      const keyboard = !zoomed && Math.max(window.innerHeight, root.clientHeight) - view.height > KEYBOARD;
      root.toggleAttribute('data-keyboard', keyboard);
      root.style.setProperty('--view-top', `${view.offsetTop}px`);
      root.style.setProperty('--view-height', `${view.height}px`);
      // The sheet just got lower: the box being typed in may have gone out of its view.
      if (keyboard && !typing && document.activeElement?.closest('dialog')) document.activeElement.scrollIntoView({ block: 'nearest' });
      typing = keyboard;
    };
    look();
    view.addEventListener('resize', look);
    view.addEventListener('scroll', look);
    return () => {
      view.removeEventListener('resize', look);
      view.removeEventListener('scroll', look);
      for (const name of ['data-short', 'data-keyboard']) root.removeAttribute(name);
      for (const name of ['--view-top', '--view-height']) root.style.removeProperty(name);
    };
  }, []);
}
