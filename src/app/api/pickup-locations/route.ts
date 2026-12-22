import { NextResponse } from 'next/server';
import { desc, eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { pickupLocations } from '@/lib/schema';
import { requireUser } from '@/lib/api-auth';
import { serverError } from '@/lib/api-utils';

const MAX_LOCATIONS = 100;

/** Active pickup locations a signed-in customer can choose at checkout. */
export async function GET() {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  try {
    const locations = await db
      .select({
        id: pickupLocations.id,
        name: pickupLocations.name,
        address: pickupLocations.address,
        instructions: pickupLocations.instructions,
        latitude: pickupLocations.latitude,
        longitude: pickupLocations.longitude,
        isActive: pickupLocations.isActive,
      })
      .from(pickupLocations)
      .where(eq(pickupLocations.isActive, true))
      .orderBy(desc(pickupLocations.createdAt))
      .limit(MAX_LOCATIONS);

    return NextResponse.json(
      { success: true, data: locations },
      { headers: { 'Cache-Control': 'private, max-age=60' } }
    );
  } catch (error) {
    return serverError('pickup-locations', error, 'Failed to fetch pickup locations');
  }
}
