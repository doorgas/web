import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/api-auth';
import { serverError } from '@/lib/api-utils';
import { getLoyaltyDashboardData } from '@/lib/loyalty';
import { isDatabaseConfigured } from '@/lib/settings';

// GET /api/loyalty/dashboard - loyalty figures of the signed-in user.
// A userId in the query string is ignored: the identity comes from the session.
export async function GET() {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  if (!isDatabaseConfigured()) {
    return NextResponse.json({
      success: true,
      data: { availablePoints: 0, rewardValue: 0, thisMonthPoints: 0, totalRedeemed: 0, redemptionValue: 0.01 },
      message: 'Database not configured - returning default values',
    });
  }

  try {
    const data = await getLoyaltyDashboardData(auth.user.id);

    return NextResponse.json({
      success: true,
      data: {
        availablePoints: data.availablePoints,
        rewardValue: data.rewardValue,
        thisMonthPoints: data.thisMonthPoints,
        totalRedeemed: data.totalRedeemed,
        redemptionValue: data.redemptionValue,
      },
    });
  } catch (error) {
    return serverError('loyalty/dashboard', error, 'Failed to fetch loyalty data');
  }
}
