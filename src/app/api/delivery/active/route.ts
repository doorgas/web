import { NextResponse } from 'next/server';
import { and, desc, eq, notInArray } from 'drizzle-orm';
import { db } from '@/lib/db';
import { orders, drivers, user } from '@/lib/schema';
import { requireUser } from '@/lib/api-auth';
import { serverError } from '@/lib/api-utils';
import { isDatabaseConfigured } from '@/lib/settings';

/** The signed-in customer's own most recent order that is still in progress. */
export async function GET() {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  try {
    if (!isDatabaseConfigured()) {
      return NextResponse.json({
        success: true,
        data: null,
        message: 'No active delivery found',
      });
    }

    const [active] = await db
      .select({
        orderNumber: orders.orderNumber,
        orderStatus: orders.status,
        deliveryStatus: orders.deliveryStatus,
        createdAt: orders.createdAt,
        eta: orders.deliveryTime,
        serviceDate: orders.serviceDate,
        serviceTime: orders.serviceTime,
        driverId: drivers.id,
        driverName: user.name,
        driverPhone: user.phone,
        vehicleType: drivers.vehicleType,
        vehicleMake: drivers.vehicleMake,
        vehicleModel: drivers.vehicleModel,
        vehiclePlateNumber: drivers.vehiclePlateNumber,
        driverStatus: drivers.status,
      })
      .from(orders)
      .leftJoin(drivers, eq(orders.assignedDriverId, drivers.id))
      .leftJoin(user, eq(drivers.userId, user.id))
      .where(
        and(
          eq(orders.userId, auth.user.id),
          notInArray(orders.status, ['delivered', 'cancelled', 'completed'])
        )
      )
      .orderBy(desc(orders.createdAt))
      .limit(1);

    if (!active) {
      return NextResponse.json({
        success: true,
        data: null,
        message: 'No active delivery found',
      });
    }

    return NextResponse.json({
      success: true,
      data: {
        orderNumber: active.orderNumber,
        orderStatus: active.orderStatus,
        deliveryStatus: active.deliveryStatus,
        driver: active.driverId
          ? {
              name: active.driverName,
              phone: active.driverPhone,
              vehicleType: active.vehicleType,
              vehicleMake: active.vehicleMake,
              vehicleModel: active.vehicleModel,
              vehiclePlateNumber: active.vehiclePlateNumber,
              status: active.driverStatus,
            }
          : null,
        createdAt: active.createdAt,
        eta: active.eta,
        serviceDate: active.serviceDate,
        serviceTime: active.serviceTime,
      },
    });
  } catch (error) {
    return serverError('delivery/active', error, 'Failed to fetch active delivery data');
  }
}
