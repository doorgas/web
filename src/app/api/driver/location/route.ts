import { NextRequest, NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { drivers } from '@/lib/schema';
import { requireDriver } from '@/lib/api-auth';
import { asNumber, asOptionalText, badRequest, notFound, readJsonObject, serverError } from '@/lib/api-utils';

const MAX_ADDRESS_LENGTH = 255;

/** Update the signed-in driver's own current position. */
export async function PUT(req: NextRequest) {
  const auth = await requireDriver();
  if (!auth.ok) return auth.response;

  try {
    const body = await readJsonObject(req);

    if (body.latitude === undefined || body.longitude === undefined) {
      return badRequest('Latitude and longitude are required');
    }

    if (typeof body.latitude !== 'number' || typeof body.longitude !== 'number') {
      return badRequest('Latitude and longitude must be numbers');
    }

    const latitude = asNumber(body.latitude, -90, 90);
    const longitude = asNumber(body.longitude, -180, 180);
    if (latitude === null || longitude === null) {
      return badRequest('Invalid coordinates');
    }

    if (body.address !== undefined && body.address !== null && typeof body.address !== 'string') {
      return badRequest('Address must be a string');
    }
    const address = asOptionalText(body.address, MAX_ADDRESS_LENGTH) || `${latitude}, ${longitude}`;

    const [result] = await db
      .update(drivers)
      .set({
        currentLatitude: latitude.toString(),
        currentLongitude: longitude.toString(),
        currentAddress: address,
        updatedAt: new Date(),
      })
      .where(eq(drivers.id, auth.driver.id));

    if (result.affectedRows !== 1) {
      return notFound('Driver not found');
    }

    return NextResponse.json({
      success: true,
      message: 'Driver location updated successfully',
      location: { latitude, longitude, address },
    });
  } catch (error) {
    return serverError('driver/location', error, 'Failed to update driver location');
  }
}
