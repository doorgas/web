import { NextRequest, NextResponse } from 'next/server';
import { and, eq, notInArray } from 'drizzle-orm';
import { db } from '@/lib/db';
import { orders } from '@/lib/schema';
import { requireUser } from '@/lib/api-auth';
import { asId, badRequest, conflict, notFound, readJsonObject, serverError } from '@/lib/api-utils';
import { releasePendingPointsForOrder } from '@/lib/loyalty';
import { rateLimit, tooManyRequests } from '@/lib/rate-limit';
import { isDatabaseConfigured } from '@/lib/settings';

/**
 * PATCH /api/orders/[orderId]/status
 *
 * The only transition a customer may make: closing their OWN order as
 * 'completed', once it was delivered (delivery orders) or for pickup orders.
 * Every other status / delivery status is set by staff and drivers elsewhere.
 */
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ orderId: string }> }
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const userId = auth.user.id;

  const limit = rateLimit(`order-status:${userId}`, 30, 60_000);
  if (!limit.ok) return tooManyRequests(limit.retryAfterSeconds);

  const orderId = asId((await params).orderId);
  if (!orderId) return notFound('Order not found');

  // Any deliveryStatus (or other field) in the body is ignored on purpose.
  const body = await readJsonObject(request);
  if (body.status !== 'completed') {
    return badRequest('Only the status "completed" can be set');
  }

  if (!isDatabaseConfigured()) {
    return NextResponse.json({ success: false, error: 'Database not configured' }, { status: 500 });
  }

  try {
    const [order] = await db
      .select({
        id: orders.id,
        userId: orders.userId,
        status: orders.status,
        orderType: orders.orderType,
        deliveryStatus: orders.deliveryStatus,
        paymentStatus: orders.paymentStatus,
      })
      .from(orders)
      .where(eq(orders.id, orderId))
      .limit(1);

    // Someone else's order looks exactly like a missing one.
    if (!order || order.userId !== userId) return notFound('Order not found');

    if (order.status === 'cancelled') {
      return conflict('A cancelled order cannot be completed');
    }

    const alreadyCompleted = order.status === 'completed';
    const orderType = order.orderType || 'delivery';
    const delivered = order.deliveryStatus === 'delivered';

    if (!alreadyCompleted && !(orderType === 'pickup' || (orderType === 'delivery' && delivered))) {
      return conflict('This order can be marked as completed once it has been delivered');
    }

    // Points are only released by something the customer cannot produce alone:
    // a recorded delivery / hand-over or a recorded payment.
    const mayReleasePoints = delivered || order.paymentStatus === 'paid';

    const outcome = await db.transaction(async (tx) => {
      if (!alreadyCompleted) {
        const [result] = await tx
          .update(orders)
          .set({ status: 'completed', updatedAt: new Date() })
          .where(
            and(
              eq(orders.id, orderId),
              eq(orders.userId, userId),
              notInArray(orders.status, ['completed', 'cancelled'])
            )
          );

        if (result.affectedRows !== 1) {
          // A concurrent request closed the order first: fine if it completed it.
          const [current] = await tx
            .select({ status: orders.status })
            .from(orders)
            .where(and(eq(orders.id, orderId), eq(orders.userId, userId)))
            .limit(1);
          if (!current) return 'missing' as const;
          if (current.status !== 'completed') return 'cancelled' as const;
        }
      }

      if (mayReleasePoints) {
        await releasePendingPointsForOrder(tx, userId, orderId);
      }
      return 'completed' as const;
    });

    if (outcome === 'missing') return notFound('Order not found');
    if (outcome === 'cancelled') return conflict('A cancelled order cannot be completed');

    return NextResponse.json({
      success: true,
      message: alreadyCompleted ? 'Order is already completed' : 'Order status updated successfully',
      status: 'completed',
    });
  } catch (error) {
    return serverError('orders/status', error, 'Failed to update order status');
  }
}
