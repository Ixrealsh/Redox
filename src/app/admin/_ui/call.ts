'use client';

/** Asks an admin route to do something. Throws words that can be shown as they are. */
export async function call<T = Record<string, any>>(url: string, method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE' = 'POST', body?: unknown): Promise<T & { message?: string }> {
  let response: Response;
  try {
    response = await fetch(url, { method, cache: 'no-store', ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
  } catch {
    throw new Error('No connection. Check your internet and try again.');
  }
  const data = await response.json().catch(() => null);
  if (response.status === 401 && data?.code === 'signed_out') {
    window.location.assign(`/admin/sign-in?next=${encodeURIComponent(window.location.pathname + window.location.search)}`);
    throw new Error('You are signed out. Sign in again.');
  }
  if (response.ok && data && data.success !== false) return data;
  throw Object.assign(new Error(data?.error || 'That did not work. Try again.'), { data });
}
