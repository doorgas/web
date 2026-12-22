import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/api-auth';
import { getDeliveryStatus } from '@/lib/settings';

// GET - Fetch delivery availability. When the stored state cannot be read the
// helper reports delivery as unavailable (never as enabled).
export async function GET() {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const status = await getDeliveryStatus();
  return NextResponse.json({
    enabled: status.enabled,
    message: status.message,
    timestamp: status.timestamp,
  });
}
