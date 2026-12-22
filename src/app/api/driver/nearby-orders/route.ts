import { NextRequest, NextResponse } from 'next/server';
import { randomUUID } from 'crypto';
import { and, desc, eq, inArray, isNotNull, isNull, ne, notExists, notInArray, or, sql } from 'drizzle-orm';
import { db } from '@/lib/db';
import { orders, orderItems, user, driverOrderRejections } from '@/lib/schema';
import { requireDriver } from '@/lib/api-auth';
import { asEnum, asId, badRequest, clampInt, conflict, notFound, readJsonObject, serverError } from '@/lib/api-utils';
import { isDuplicateKeyError } from '@/lib/db-errors';
import { getTravelTimeEstimates } from '@/lib/maps-utils';
import { rateLimit, tooManyRequests } from '@/lib/rate-limit';

const DEFAULT_RADIUS_MILES = 6; // approximately 10km
const MAX_RADIUS_MILES = 50;
const MAX_NEARBY_ORDERS = 20;
const MILES_PER_DEGREE_LATITUDE = 69;

/** Main order statuses for which a delivery can no longer be offered to drivers. */
const CLOSED_ORDER_STATUSES = ['cancelled', 'completed', 'delivered'];

const ORDER_ACTIONS = ['accept', 'reject'] as const;

const toNumber = (value: unknown): number => {
  const parsed = typeof value === 'number' ? value : parseFloat(String(value ?? ''));
  return Number.isFinite(parsed) ? parsed : 0;
};

/** Unassigned, still open delivery orders around the signed-in driver's current position. */
export async function GET(req: NextRequest) {
  const auth = await requireDriver();
  if (!auth.ok) return auth.response;

  // Every search can trigger a paid Distance Matrix request.
  const limit = rateLimit(`driver-nearby-orders:${auth.user.id}`, 30, 60_000);
  if (!limit.ok) return tooManyRequests(limit.retryAfterSeconds);

  try {
    const driver = auth.driver;
    const { searchParams } = new URL(req.url);

    // Radius requested by the driver's app, limited to a sane range.
    const radiusMiles = clampInt(searchParams.get('radius'), DEFAULT_RADIUS_MILES, 1, MAX_RADIUS_MILES);

    if (driver.status === 'offline') {
      return NextResponse.json({
        success: true,
        orders: [],
        message: 'Driver is not active or offline',
      });
    }

    const driverLat = driver.currentLatitude ? parseFloat(driver.currentLatitude.toString()) : NaN;
    const driverLng = driver.currentLongitude ? parseFloat(driver.currentLongitude.toString()) : NaN;

    if (
      !Number.isFinite(driverLat) ||
      !Number.isFinite(driverLng) ||
      Math.abs(driverLat) > 90 ||
      Math.abs(driverLng) > 180
    ) {
      return NextResponse.json(
        { success: false, error: 'Driver location not available. Please update your location.' },
        { status: 400 }
      );
    }

    // Haversine distance in miles. The acos argument is clamped to [-1, 1]:
    // rounding can push it just outside for (almost) identical points, which
    // would make the distance NULL.
    const distanceMiles = sql`(
      3959 * acos(LEAST(1, GREATEST(-1,
        cos(radians(${driverLat})) *
        cos(radians(${orders.shippingLatitude})) *
        cos(radians(${orders.shippingLongitude}) - radians(${driverLng})) +
        sin(radians(${driverLat})) *
        sin(radians(${orders.shippingLatitude}))
      )))
    )`;

    // Cheap bounding box first, so the exact distance is only computed for
    // orders in the neighbourhood.
    const latDelta = radiusMiles / MILES_PER_DEGREE_LATITUDE;
    const boundingBox = [
      sql`${orders.shippingLatitude} BETWEEN ${driverLat - latDelta} AND ${driverLat + latDelta}`,
    ];
    const cosLat = Math.cos((driverLat * Math.PI) / 180);
    if (cosLat > 0.01) {
      const lngDelta = radiusMiles / (MILES_PER_DEGREE_LATITUDE * cosLat);
      // Skip the longitude band where it would cross the antimeridian.
      if (driverLng - lngDelta >= -180 && driverLng + lngDelta <= 180) {
        boundingBox.push(
          sql`${orders.shippingLongitude} BETWEEN ${driverLng - lngDelta} AND ${driverLng + lngDelta}`
        );
      }
    }

    // Only orders that are:
    // 1. Delivery orders not assigned to any driver and still pending delivery
    // 2. Still open (not cancelled, completed or delivered)
    // 3. Within the radius of the driver's position
    // 4. Not previously rejected by this driver
    const nearbyOrders = await db
      .select({
        id: orders.id,
        orderNumber: orders.orderNumber,
        totalAmount: orders.totalAmount,
        status: orders.status,
        deliveryStatus: orders.deliveryStatus,
        paymentStatus: orders.paymentStatus,
        notes: orders.notes,
        deliveryInstructions: orders.deliveryInstructions,
        shippingFirstName: orders.shippingFirstName,
        shippingAddress1: orders.shippingAddress1,
        shippingAddress2: orders.shippingAddress2,
        shippingCity: orders.shippingCity,
        shippingState: orders.shippingState,
        shippingPostalCode: orders.shippingPostalCode,
        shippingLatitude: orders.shippingLatitude,
        shippingLongitude: orders.shippingLongitude,
        orderPhone: orders.phone,
        serviceDate: orders.serviceDate,
        serviceTime: orders.serviceTime,
        deliveryTime: orders.deliveryTime,
        createdAt: orders.createdAt,
        customerName: user.name,
        customerPhone: user.phone,
        distance: sql<number>`${distanceMiles} AS distance`,
      })
      .from(orders)
      .leftJoin(user, eq(orders.userId, user.id))
      .where(
        and(
          or(isNull(orders.userId), ne(orders.userId, auth.user.id)),
          isNull(orders.assignedDriverId),
          eq(orders.deliveryStatus, 'pending'),
          eq(orders.orderType, 'delivery'),
          notInArray(orders.status, CLOSED_ORDER_STATUSES),
          isNotNull(orders.shippingLatitude),
          isNotNull(orders.shippingLongitude),
          ...boundingBox,
          sql`${distanceMiles} <= ${radiusMiles}`,
          notExists(
            db
              .select({ id: driverOrderRejections.id })
              .from(driverOrderRejections)
              .where(
                and(
                  eq(driverOrderRejections.driverId, driver.id),
                  eq(driverOrderRejections.orderId, orders.id)
                )
              )
          )
        )
      )
      .orderBy(sql`distance ASC`, desc(orders.createdAt))
      .limit(MAX_NEARBY_ORDERS);

    const destinations = nearbyOrders.map((order) => ({
      latitude: toNumber(order.shippingLatitude),
      longitude: toNumber(order.shippingLongitude),
    }));
    const orderIds = nearbyOrders.map((order) => order.id);

    // One items query and one Distance Matrix request for all orders, in parallel.
    const loadItems = async () => {
      if (orderIds.length === 0) return [];
      return db
        .select({
          id: orderItems.id,
          orderId: orderItems.orderId,
          productName: orderItems.productName,
          quantity: orderItems.quantity,
          price: orderItems.price,
          totalPrice: orderItems.totalPrice,
        })
        .from(orderItems)
        .where(inArray(orderItems.orderId, orderIds));
    };

    const [itemRows, travelTimes] = await Promise.all([
      loadItems(),
      getTravelTimeEstimates({ latitude: driverLat, longitude: driverLng }, destinations),
    ]);

    const itemsByOrder = new Map<string, (typeof itemRows)[number][]>();
    for (const item of itemRows) {
      const list = itemsByOrder.get(item.orderId);
      if (list) list.push(item);
      else itemsByOrder.set(item.orderId, [item]);
    }

    const now = Date.now();
    const ordersWithItems = nearbyOrders.map((order, index) => {
      const travelTime = travelTimes[index] ?? null;

      return {
        id: order.id,
        orderNumber: order.orderNumber,
        items: (itemsByOrder.get(order.id) ?? []).map((item) => ({
          id: item.id,
          productName: item.productName,
          quantity: item.quantity,
          price: toNumber(item.price),
          totalPrice: toNumber(item.totalPrice),
        })),
        total: toNumber(order.totalAmount),
        status: order.status,
        deliveryStatus: order.deliveryStatus || 'pending',
        paymentStatus: order.paymentStatus,
        orderNotes: order.notes,
        deliveryInstructions: order.deliveryInstructions,
        deliveryAddress: {
          street: order.shippingAddress1 || '',
          city: order.shippingCity || '',
          state: order.shippingState || '',
          zipCode: order.shippingPostalCode || '',
          instructions: order.shippingAddress2 || '',
          latitude: destinations[index].latitude,
          longitude: destinations[index].longitude,
        },
        distance: Math.round(toNumber(order.distance) * 100) / 100, // miles, 2 decimal places
        travelTime: travelTime
          ? {
              duration: travelTime.duration,
              durationValue: travelTime.durationValue,
              distance: travelTime.distance,
              distanceValue: travelTime.distanceValue,
              estimatedArrivalTime: new Date(now + travelTime.durationValue * 1000).toISOString(),
            }
          : null,
        createdAt: order.createdAt?.toISOString() || new Date().toISOString(),
        customerName: order.customerName || order.shippingFirstName || 'Customer',
        customerPhone: order.customerPhone || order.orderPhone || '',
        serviceDate: order.serviceDate,
        serviceTime: order.serviceTime,
        deliveryTime: order.deliveryTime,
      };
    });

    return NextResponse.json({
      success: true,
      orders: ordersWithItems,
      driverLocation: {
        latitude: driverLat,
        longitude: driverLng,
      },
      searchRadius: radiusMiles,
      totalOrders: ordersWithItems.length,
    });
  } catch (error) {
    return serverError('driver/nearby-orders', error, 'Failed to fetch nearby orders');
  }
}

// The signed-in driver accepts or rejects an offered order.
export async function POST(req: NextRequest) {
  const auth = await requireDriver();
  if (!auth.ok) return auth.response;

  try {
    const body = await readJsonObject(req);
    const driverId = auth.driver.id;

    const orderId = asId(body.orderId);
    if (!orderId) {
      return badRequest('A valid order ID is required');
    }

    const action = asEnum(body.action, ORDER_ACTIONS);
    if (!action) {
      return badRequest('Invalid action. Use "accept" or "reject"');
    }

    if (action === 'accept') {
      // One conditional statement: the order is only taken while it is still
      // unassigned and open, so two drivers can never both accept it.
      const [result] = await db
        .update(orders)
        .set({
          assignedDriverId: driverId,
          deliveryStatus: 'assigned',
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(orders.id, orderId),
            isNull(orders.assignedDriverId),
            eq(orders.deliveryStatus, 'pending'),
            eq(orders.orderType, 'delivery'),
            notInArray(orders.status, CLOSED_ORDER_STATUSES),
            // Never the driver's own order (see delivery-status).
            or(isNull(orders.userId), ne(orders.userId, auth.user.id))
          )
        );

      if (result.affectedRows !== 1) {
        return conflict('Order is no longer available');
      }

      return NextResponse.json({
        success: true,
        message: 'Order accepted successfully',
        orderId,
      });
    }

    // Reject: remember it so this order is not offered to this driver again.
    const [[order], [existing]] = await Promise.all([
      db.select({ id: orders.id }).from(orders).where(eq(orders.id, orderId)).limit(1),
      db
        .select({ id: driverOrderRejections.id })
        .from(driverOrderRejections)
        .where(and(eq(driverOrderRejections.driverId, driverId), eq(driverOrderRejections.orderId, orderId)))
        .limit(1),
    ]);

    if (!order) return notFound('Order not found');

    if (!existing) {
      const now = new Date();
      try {
        await db.insert(driverOrderRejections).values({
          id: randomUUID(),
          driverId,
          orderId,
          rejectedAt: now,
          createdAt: now,
        });
      } catch (rejectionError) {
        // Already recorded by a concurrent request: nothing left to do.
        if (!isDuplicateKeyError(rejectionError)) throw rejectionError;
      }
    }

    // The order remains unassigned and available for other drivers (but not this one)
    return NextResponse.json({
      success: true,
      message: 'Order rejected',
      orderId,
    });
  } catch (error) {
    return serverError('driver/nearby-orders', error, 'Failed to handle order action');
  }
}
