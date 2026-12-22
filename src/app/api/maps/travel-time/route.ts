import { NextRequest, NextResponse } from 'next/server';
import { getTravelTimeEstimate } from '@/lib/maps-utils';
import { requireDriver } from '@/lib/api-auth';
import { asNumber, badRequest, serverError } from '@/lib/api-utils';
import { rateLimit, tooManyRequests } from '@/lib/rate-limit';

/** Driving time between two points. Drivers only: every call is a paid Google Maps request. */
export async function GET(req: NextRequest) {
  const auth = await requireDriver();
  if (!auth.ok) return auth.response;

  const limit = rateLimit(`maps-travel-time:${auth.user.id}`, 60, 60_000);
  if (!limit.ok) return tooManyRequests(limit.retryAfterSeconds);

  try {
    const { searchParams } = new URL(req.url);

    const rawValues = ['originLat', 'originLng', 'destLat', 'destLng'].map((name) => searchParams.get(name));
    if (rawValues.some((value) => !value)) {
      return badRequest('Origin and destination coordinates are required');
    }

    const originLat = asNumber(rawValues[0], -90, 90);
    const originLng = asNumber(rawValues[1], -180, 180);
    const destLat = asNumber(rawValues[2], -90, 90);
    const destLng = asNumber(rawValues[3], -180, 180);

    if (originLat === null || originLng === null || destLat === null || destLng === null) {
      return badRequest('Invalid coordinates provided');
    }

    const travelTime = await getTravelTimeEstimate(
      { latitude: originLat, longitude: originLng },
      { latitude: destLat, longitude: destLng }
    );

    if (!travelTime) {
      return NextResponse.json({ success: false, error: 'Unable to calculate travel time' }, { status: 500 });
    }

    return NextResponse.json({
      success: true,
      travelTime: {
        duration: travelTime.duration,
        durationValue: travelTime.durationValue,
        distance: travelTime.distance,
        distanceValue: travelTime.distanceValue,
        estimatedArrivalTime: new Date(Date.now() + travelTime.durationValue * 1000).toISOString(),
      },
    });
  } catch (error) {
    return serverError('maps/travel-time', error, 'Failed to calculate travel time');
  }
}
