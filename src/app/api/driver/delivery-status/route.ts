import { NextRequest, NextResponse } from 'next/server';
import { and, eq, isNull, notInArray, or } from 'drizzle-orm';
import { db } from '@/lib/db';
import { orders } from '@/lib/schema';
import { forbidden, requireDriver } from '@/lib/api-auth';
import { asEnum, asId, badRequest, conflict, notFound, readJsonObject, serverError } from '@/lib/api-utils';
import { releasePendingPointsForOrder } from '@/lib/loyalty';

/** Delivery statuses a driver can set. */
const DRIVER_SETTABLE_STATUSES = ['assigned', 'out_for_delivery', 'delivered', 'failed'] as const;
type SettableStatus = (typeof DRIVER_SETTABLE_STATUSES)[number];

/** Forward transitions a driver may make; 'delivered' is final. */
const ALLOWED_TRANSITIONS: Record<string, readonly SettableStatus[]> = {
  assigned: ['out_for_delivery'],
  out_for_delivery: ['delivered', 'failed'],
  failed: ['out_for_delivery', 'delivered'],
};

/** Main order statuses after which the delivery can no longer be changed. */
const CLOSED_ORDER_STATUSES = ['cancelled', 'completed'];

const MAX_DELIVERY_TIME_LENGTH = 50;

// Updates the delivery status (and optionally the ETA text) of an order the
// signed-in driver is responsible for. Does NOT change the main order status.
export async function PUT(req: NextRequest) {
  const auth = await requireDriver();
  if (!auth.ok) return auth.response;

  try {
    const body = await readJsonObject(req);
    const driverId = auth.driver.id;

    const orderId = asId(body.orderId);
    if (!orderId || body.deliveryStatus === undefined || body.deliveryStatus === null) {
      return badRequest('Order ID and delivery status are required');
    }

    const deliveryStatus = asEnum(body.deliveryStatus, DRIVER_SETTABLE_STATUSES);
    if (!deliveryStatus) {
      return badRequest('Invalid delivery status');
    }

    // The ETA is stored as free text (e.g. "5:30 PM").
    let deliveryTime: string | null = null;
    if (body.deliveryTime !== undefined && body.deliveryTime !== null) {
      if (typeof body.deliveryTime !== 'string') {
        return badRequest('Delivery time must be text');
      }
      const text = body.deliveryTime.trim();
      if (text.length > MAX_DELIVERY_TIME_LENGTH) {
        return badRequest(`Delivery time must be at most ${MAX_DELIVERY_TIME_LENGTH} characters`);
      }
      deliveryTime = text || null;
    }

    const [order] = await db
      .select({
        id: orders.id,
        userId: orders.userId,
        status: orders.status,
        orderType: orders.orderType,
        assignedDriverId: orders.assignedDriverId,
        deliveryStatus: orders.deliveryStatus,
      })
      .from(orders)
      .where(eq(orders.id, orderId))
      .limit(1);

    if (!order) return notFound('Order not found');

    // The order must be assigned to this driver, or be a pickup order that no
    // driver has been assigned to.
    const isOwnOrder = order.assignedDriverId === driverId;
    const isOpenPickup = order.orderType === 'pickup' && !order.assignedDriverId;
    if (!isOwnOrder && !isOpenPickup) {
      return forbidden('This order is not assigned to you');
    }
    // Delivery is what releases the customer's loyalty points, so it must be
    // confirmed by somebody other than the customer.
    if (order.userId && order.userId === auth.user.id) {
      return forbidden('You cannot deliver your own order');
    }

    if (CLOSED_ORDER_STATUSES.includes(order.status)) {
      return conflict('This order is closed and can no longer be updated');
    }

    const currentStatus = order.deliveryStatus || 'pending';
    if (currentStatus === 'delivered') {
      return conflict('This order has already been delivered');
    }

    const isStatusChange = deliveryStatus !== currentStatus;
    if (isStatusChange && !(ALLOWED_TRANSITIONS[currentStatus] ?? []).includes(deliveryStatus)) {
      return conflict(`Delivery status cannot change from ${currentStatus} to ${deliveryStatus}`);
    }

    // Same status and no ETA: nothing to do.
    if (!isStatusChange && !deliveryTime) {
      return NextResponse.json({
        success: true,
        message: `Delivery status updated to ${deliveryStatus}`,
        deliveryStatus,
      });
    }

    const updated = await db.transaction(async (tx) => {
      // Conditional update: only succeeds while the order is still in the
      // state that was just checked (same delivery status, same assignment,
      // not closed), so concurrent requests cannot apply a transition twice.
      const [result] = await tx
        .update(orders)
        .set({
          deliveryStatus,
          updatedAt: new Date(),
          ...(deliveryTime ? { deliveryTime } : {}),
        })
        .where(
          and(
            eq(orders.id, order.id),
            eq(orders.deliveryStatus, currentStatus),
            notInArray(orders.status, CLOSED_ORDER_STATUSES),
            or(
              eq(orders.assignedDriverId, driverId),
              and(eq(orders.orderType, 'pickup'), isNull(orders.assignedDriverId))
            )
          )
        );

      if (result.affectedRows !== 1) return false;

      // Delivery confirmed by the driver is what makes the customer's pending
      // loyalty points spendable.
      if (isStatusChange && deliveryStatus === 'delivered' && order.userId) {
        await releasePendingPointsForOrder(tx, order.userId, order.id);
      }
      return true;
    });

    if (!updated) {
      return conflict('The order was changed in the meantime. Please refresh and try again');
    }

    return NextResponse.json({
      success: true,
      message: `Delivery status updated to ${deliveryStatus}`,
      deliveryStatus,
    });
  } catch (error) {
    return serverError('driver/delivery-status', error, 'Failed to update delivery status');
  }
}
