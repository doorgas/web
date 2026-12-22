import { and, asc, eq, gte, sql } from 'drizzle-orm';
import { db } from '@/lib/db';
import { loyaltyPointsHistory, userLoyaltyPoints } from '@/lib/schema';
import { getSettingValues, isDatabaseConfigured } from '@/lib/settings';

/** A database handle or an open transaction. */
export type DbExecutor = Pick<typeof db, 'select' | 'insert' | 'update' | 'delete'>;

export interface CustomerPoints {
  availablePoints: number;
  totalPointsEarned: number;
  totalPointsRedeemed: number;
}

const NO_POINTS: CustomerPoints = { availablePoints: 0, totalPointsEarned: 0, totalPointsRedeemed: 0 };

/**
 * The loyalty account row of a user. A user is supposed to have exactly one;
 * ordering makes the choice deterministic if duplicates ever exist.
 */
export async function findLoyaltyAccount(executor: DbExecutor, userId: string) {
  const [account] = await executor
    .select()
    .from(userLoyaltyPoints)
    .where(eq(userLoyaltyPoints.userId, userId))
    .orderBy(asc(userLoyaltyPoints.createdAt), asc(userLoyaltyPoints.id))
    .limit(1);
  return account ?? null;
}

/**
 * Points balance of a user. Only ever call this with the id of the signed-in
 * user (taken from the session), never with an id supplied by the client.
 */
export async function getCustomerPoints(userId: string): Promise<CustomerPoints> {
  if (!isDatabaseConfigured()) return { ...NO_POINTS };

  try {
    const account = await findLoyaltyAccount(db, userId);
    if (!account) return { ...NO_POINTS };
    return {
      availablePoints: account.availablePoints || 0,
      totalPointsEarned: account.totalPointsEarned || 0,
      totalPointsRedeemed: account.totalPointsRedeemed || 0,
    };
  } catch (error) {
    console.error('Error fetching customer points:', error);
    return { ...NO_POINTS };
  }
}

export interface LoyaltyDashboardData {
  /** False when the programme is switched off (a missing `loyalty_enabled` setting means off). */
  enabled: boolean;
  availablePoints: number;
  pendingPoints: number;
  /** Cash value of the available points. */
  rewardValue: number;
  /** Points earned since the start of the current month. */
  thisMonthPoints: number;
  /** Total discount amount ever redeemed. */
  totalRedeemed: number;
  redemptionValue: number;
}

/**
 * Figures for the customer's loyalty card. Read-only: three independent
 * queries run in parallel. Only ever call this with the id of the signed-in
 * user. Throws when the database cannot be read.
 */
export async function getLoyaltyDashboardData(userId: string): Promise<LoyaltyDashboardData> {
  const startOfMonth = new Date();
  startOfMonth.setDate(1);
  startOfMonth.setHours(0, 0, 0, 0);

  // Dates are bound through the column (gte), never as a raw value in the template.
  const earnedThisMonth = and(
    eq(loyaltyPointsHistory.transactionType, 'earned'),
    gte(loyaltyPointsHistory.createdAt, startOfMonth)
  );
  const redeemed = eq(loyaltyPointsHistory.transactionType, 'redeemed');

  const [accountRows, values, totalsRows] = await Promise.all([
    db
      .select({
        availablePoints: userLoyaltyPoints.availablePoints,
        pendingPoints: userLoyaltyPoints.pendingPoints,
      })
      .from(userLoyaltyPoints)
      .where(eq(userLoyaltyPoints.userId, userId))
      .orderBy(asc(userLoyaltyPoints.createdAt), asc(userLoyaltyPoints.id))
      .limit(1),
    getSettingValues(['loyalty_enabled', 'points_redemption_value'] as const),
    db
      .select({
        thisMonth: sql<string | number>`COALESCE(SUM(CASE WHEN ${earnedThisMonth} THEN ${loyaltyPointsHistory.points} ELSE 0 END), 0)`,
        redeemed: sql<string | number>`COALESCE(SUM(CASE WHEN ${redeemed} THEN ${loyaltyPointsHistory.discountAmount} ELSE 0 END), 0)`,
      })
      .from(loyaltyPointsHistory)
      .where(eq(loyaltyPointsHistory.userId, userId)),
  ]);

  const account = accountRows[0];
  const totals = totalsRows[0];
  const redemptionValue = parseFloat(values.points_redemption_value ?? '') || 0.01;
  const availablePoints = account?.availablePoints || 0;

  return {
    enabled: values.loyalty_enabled === 'true',
    availablePoints,
    pendingPoints: account?.pendingPoints || 0,
    rewardValue: availablePoints * redemptionValue,
    // SUM() comes back as a decimal string from the driver.
    thisMonthPoints: Number(totals?.thisMonth) || 0,
    totalRedeemed: Number(totals?.redeemed) || 0,
    redemptionValue,
  };
}

/**
 * Turn the points a customer earned with an order from "pending" into
 * "available". Must run inside a transaction; the history rows are locked so
 * the same points can never be released twice. Returns the number of points
 * released.
 */
export async function releasePendingPointsForOrder(
  tx: DbExecutor,
  userId: string,
  orderId: string
): Promise<number> {
  const pendingFilter = and(
    eq(loyaltyPointsHistory.userId, userId),
    eq(loyaltyPointsHistory.orderId, orderId),
    eq(loyaltyPointsHistory.transactionType, 'earned'),
    eq(loyaltyPointsHistory.status, 'pending')
  );

  const pendingRows = await tx
    .select({ id: loyaltyPointsHistory.id, points: loyaltyPointsHistory.points })
    .from(loyaltyPointsHistory)
    .where(pendingFilter)
    .for('update');

  const total = pendingRows.reduce((sum, row) => sum + row.points, 0);
  if (pendingRows.length === 0 || total <= 0) return 0;

  await tx
    .update(loyaltyPointsHistory)
    .set({ status: 'available', createdAt: new Date() })
    .where(pendingFilter);

  await tx
    .update(userLoyaltyPoints)
    .set({
      availablePoints: sql`COALESCE(${userLoyaltyPoints.availablePoints}, 0) + ${total}`,
      pendingPoints: sql`GREATEST(COALESCE(${userLoyaltyPoints.pendingPoints}, 0) - ${total}, 0)`,
      updatedAt: new Date(),
    })
    .where(eq(userLoyaltyPoints.userId, userId));

  return total;
}
