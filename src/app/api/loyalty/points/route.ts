import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { requireUser } from '@/lib/api-auth';
import { asNumber, serverError } from '@/lib/api-utils';
import { findLoyaltyAccount } from '@/lib/loyalty';
import { getLoyaltySettings, isDatabaseConfigured } from '@/lib/settings';

const NO_POINTS = { availablePoints: 0, totalPointsEarned: 0, totalPointsRedeemed: 0 };

// GET /api/loyalty/points - points balance of the signed-in user.
// A userId in the query string is ignored: the identity comes from the session.
// Points are only ever redeemed inside checkout; this route has no write handler.
export async function GET(request: NextRequest) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  if (!isDatabaseConfigured()) {
    return NextResponse.json({
      success: true,
      data: { availablePoints: 0, maxRedemption: 0 },
      points: NO_POINTS,
      message: 'Database not configured',
    });
  }

  try {
    const orderAmount = asNumber(request.nextUrl.searchParams.get('orderAmount'), 0, 10_000_000) ?? 0;

    const [settings, account] = await Promise.all([getLoyaltySettings(), findLoyaltyAccount(db, auth.user.id)]);

    if (!settings.enabled) {
      return NextResponse.json({
        success: true,
        data: { availablePoints: 0, maxRedemption: 0 },
        points: NO_POINTS,
        message: 'Loyalty program disabled',
      });
    }

    const availablePoints = account?.availablePoints || 0;

    // Maximum points that can be redeemed for an order of this amount
    const maxOrderRedemption = Math.floor(
      (orderAmount * settings.maxRedemptionPercent) / 100 / settings.redemptionValue
    );
    const maxRedemption = Math.min(
      availablePoints,
      maxOrderRedemption,
      availablePoints >= settings.redemptionMinimum ? availablePoints : 0
    );

    return NextResponse.json({
      success: true,
      data: {
        availablePoints,
        maxRedemption,
        redemptionValue: settings.redemptionValue,
        minimumRedemption: settings.redemptionMinimum,
      },
      points: {
        availablePoints,
        totalPointsEarned: account?.totalPointsEarned || 0,
        totalPointsRedeemed: account?.totalPointsRedeemed || 0,
      },
    });
  } catch (error) {
    return serverError('loyalty/points', error, 'Failed to fetch points');
  }
}
