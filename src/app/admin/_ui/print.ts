'use client';

import { buildSlipsHtml } from '@/lib/order-slip';
import type { Order } from '@/types/product';
import { call } from './call';

export const POPUP_BLOCKED = 'Your browser blocked the print window. Allow pop-ups for this site, then try again.';

/** Puts a page in the window and prints it once its pictures are there. */
function fill(page: Window, html: string, fit?: (page: Window) => void) {
  page.document.open();
  page.document.write(html);
  page.document.close();
  page.onload = () => {
    fit?.(page);
    page.requestAnimationFrame(() => {
      page.focus();
      page.print();
    });
  };
}

/** A long address shrinks to fit the paper instead of running off it. */
function fitSlips(page: Window) {
  for (const sheet of page.document.querySelectorAll<HTMLElement>('.sheet')) {
    const content = sheet.querySelector<HTMLElement>('.receipt-content');
    if (!content) continue;
    const style = page.getComputedStyle(sheet);
    const room = sheet.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
    if (content.scrollHeight <= room) continue;
    const scale = room / content.scrollHeight;
    content.style.width = `${100 / scale}%`;
    content.style.transform = `scale(${scale})`;
  }
}

/**
 * Prints the slips of these orders, always from the newest details. Printing
 * one that waits starts its packing. `onlyWaiting`: leave out any that someone
 * else started in the meantime, so nobody packs the same order twice.
 *
 * Call it straight from a tap: browsers only allow a new window then.
 */
export async function printSlips(ids: number[], onlyWaiting = false): Promise<{ started: number[]; message: string }> {
  const page = window.open('', '_blank', 'width=820,height=1000');
  if (!page) throw new Error(POPUP_BLOCKED);
  page.document.write('<title>Slip</title><p style="font:16px system-ui;text-align:center;margin-top:40vh">One moment…</p>');
  try {
    const { orders, started, message } = await call<{ orders: Order[]; started: number[] }>('/api/admin/orders', 'POST', { action: 'print', orderIds: ids, start: onlyWaiting });
    fill(page, buildSlipsHtml(orders, window.location.origin), fitSlips);
    return { started, message: message ?? 'Done' };
  } catch (error) {
    page.close();
    throw error;
  }
}

export function printHtml(html: string): boolean {
  const page = window.open('', '_blank', 'width=860,height=1000');
  if (page) fill(page, html);
  return Boolean(page);
}
