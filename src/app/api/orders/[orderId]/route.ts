import { NextRequest, NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { orders, drivers } from '@/lib/schema';
import { forbidden, requireUser } from '@/lib/api-auth';
import { asId, notFound, serverError } from '@/lib/api-utils';

// GET /api/orders/[orderId] - order details for its customer or its assigned driver
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ orderId: string }> }
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const orderId = asId((await params).orderId);
  if (!orderId) return notFound('Order not found');

  try {
    const [orderData] = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
    if (!orderData) return notFound('Order not found');

    let hasAccess = orderData.userId === auth.user.id;

    if (!hasAccess && orderData.assignedDriverId) {
      // orders.assignedDriverId holds drivers.id, so resolve the caller's driver row first.
      const [driver] = await db
        .select({ id: drivers.id })
        .from(drivers)
        .where(eq(drivers.userId, auth.user.id))
        .limit(1);
      hasAccess = Boolean(driver && driver.id === orderData.assignedDriverId);
    }

    if (!hasAccess) return forbidden('Access denied');

    return NextResponse.json(orderData);
  } catch (error) {
    return serverError('orders/get', error);
  }
}
