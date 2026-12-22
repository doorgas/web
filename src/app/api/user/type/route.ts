import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/api-auth';

/** The signed-in user's own account type (taken from the session). */
export async function GET() {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  return NextResponse.json({
    success: true,
    userType: auth.user.userType || 'customer',
  });
}
