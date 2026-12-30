import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { currentStaff } from '@/lib/admin-auth';
import { safeNext } from '@/lib/admin-page';
import { SignIn } from './SignIn';

export const metadata: Metadata = { title: 'Sign in' };

export default async function SignInPage({ searchParams }: PageProps<'/admin/sign-in'>) {
  const next = safeNext((await searchParams).next);
  if (await currentStaff()) redirect(next);
  return <SignIn next={next} />;
}
