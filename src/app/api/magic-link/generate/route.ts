import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/api-auth';

/** Invitation links are created in the admin panel; this endpoint only points to the validator. */
export async function GET() {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  return NextResponse.json({
    message: 'Use POST /api/magic-link/verify to validate tokens',
  });
}
