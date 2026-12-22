import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/api-auth';
import { serverError } from '@/lib/api-utils';
import { getLoyaltySettings } from '@/lib/settings';

// GET /api/loyalty/settings - loyalty programme settings for display (cached per instance)
export async function GET() {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  try {
    const settings = await getLoyaltySettings();
    return NextResponse.json({ success: true, settings });
  } catch (error) {
    return serverError('loyalty/settings', error, 'Failed to fetch loyalty settings');
  }
}
