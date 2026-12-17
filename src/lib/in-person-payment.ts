import { z } from 'zod';

export const phonePaymentSchema = z.object({
  orderId: z.number().int().positive(),
  provider: z.enum(['mtn', 'atl', 'vod']),
  expectedTotal: z.number().positive().finite(),
  expectedPhone: z.string().regex(/^233\d{9}$/),
  expectedEmail: z.union([z.email(), z.literal('')]).optional().default(''),
  customerConsented: z.literal(true)
}).strict();

export const createPhonePaymentSchema = z.object({
  provider: z.enum(['mtn', 'atl', 'vod']),
  expectedTotal: z.number().positive().finite(),
  customerConsented: z.literal(true)
}).strict();

/** The fallback is supplied only by server configuration, never by the browser. */
export function resolvePhonePaymentEmail(customerEmail: string, adminEmail: string): string | null {
  const email = customerEmail.trim() || adminEmail.trim();
  return z.email().max(255).safeParse(email).success ? email : null;
}

export function isPhonePayment(reference?: string): boolean {
  return Boolean(reference?.startsWith('RDX-IP-'));
}

export function isSameOriginJson(request: Request): boolean {
  return request.headers.get('origin') === new URL(request.url).origin &&
    request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() === 'application/json';
}
