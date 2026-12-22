import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/api-auth';
import { getShippingStatus } from '@/lib/settings';

// GET - Fetch shipping availability. When the stored state cannot be read the
// helper reports shipping as unavailable (never as enabled).
export async function GET() {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const status = await getShippingStatus();
  return NextResponse.json({
    enabled: status.enabled,
    message: status.message,
    timestamp: status.timestamp,
  });
}
