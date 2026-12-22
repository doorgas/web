import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { user } from '@/lib/schema';
import { requireDriver } from '@/lib/api-auth';
import { serverError } from '@/lib/api-utils';

/** The signed-in driver's own profile. */
export async function GET() {
  const auth = await requireDriver();
  if (!auth.ok) return auth.response;

  try {
    const driver = auth.driver;

    const [account] = await db
      .select({ name: user.name, email: user.email, phone: user.phone })
      .from(user)
      .where(eq(user.id, auth.user.id))
      .limit(1);

    return NextResponse.json({
      success: true,
      driver: {
        id: driver.id,
        name: account?.name || auth.user.name || '',
        email: account?.email || auth.user.email || '',
        phone: account?.phone || '',
        status: driver.status || 'offline',
        vehicleType: driver.vehicleType || '',
        vehiclePlateNumber: driver.vehiclePlateNumber || '',
        baseLocation: driver.baseLocation || '',
        currentLatitude: driver.currentLatitude ? parseFloat(driver.currentLatitude.toString()) : undefined,
        currentLongitude: driver.currentLongitude ? parseFloat(driver.currentLongitude.toString()) : undefined,
        currentAddress: driver.currentAddress || '',
      },
    });
  } catch (error) {
    return serverError('driver/info', error, 'Failed to fetch driver information');
  }
}
