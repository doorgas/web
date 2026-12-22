import { NextResponse } from 'next/server';
import { and, desc, eq, inArray, isNull, or } from 'drizzle-orm';
import { db } from '@/lib/db';
import { orders, orderItems, user, pickupLocations } from '@/lib/schema';
import { requireDriver } from '@/lib/api-auth';
import { serverError } from '@/lib/api-utils';

/** The delivery states the driver UI shows (active and completed tabs). */
const VISIBLE_DELIVERY_STATUSES = ['assigned', 'out_for_delivery', 'delivered', 'failed'];
const MAX_ORDERS = 200;

const toNumber = (value: unknown): number => {
  const parsed = typeof value === 'number' ? value : parseFloat(String(value ?? ''));
  return Number.isFinite(parsed) ? parsed : 0;
};

const toOptionalNumber = (value: unknown): number | undefined => {
  if (value === null || value === undefined || value === '') return undefined;
  const parsed = parseFloat(String(value));
  return Number.isFinite(parsed) ? parsed : undefined;
};

/**
 * The variation a customer picked is stored as JSON in `addons` and is
 * customer-controlled: keep only primitive attribute values, as strings.
 */
function readVariation(addons: unknown): { selectedAttributes?: Record<string, string>; variantSku?: string } {
  let data: unknown = addons;
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data);
    } catch {
      return {};
    }
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return {};

  const { selectedAttributes: rawAttributes, variantSku: rawSku } = data as Record<string, unknown>;

  const selectedAttributes: Record<string, string> = {};
  if (typeof rawAttributes === 'object' && rawAttributes !== null && !Array.isArray(rawAttributes)) {
    for (const [key, value] of Object.entries(rawAttributes as Record<string, unknown>).slice(0, 20)) {
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
        selectedAttributes[key.slice(0, 100)] = String(value).slice(0, 200);
      }
    }
  }

  return {
    selectedAttributes: Object.keys(selectedAttributes).length > 0 ? selectedAttributes : undefined,
    variantSku: typeof rawSku === 'string' && rawSku ? rawSku.slice(0, 100) : undefined,
  };
}

/**
 * Orders the signed-in driver works on: delivery orders assigned to them and
 * dispatched pickup orders (their own or not assigned to any driver).
 */
export async function GET() {
  const auth = await requireDriver();
  if (!auth.ok) return auth.response;

  try {
    const driverId = auth.driver.id;

    const driverOrders = await db
      .select({
        id: orders.id,
        orderNumber: orders.orderNumber,
        userId: orders.userId,
        orderType: orders.orderType,
        totalAmount: orders.totalAmount,
        status: orders.status,
        deliveryStatus: orders.deliveryStatus,
        paymentStatus: orders.paymentStatus,
        notes: orders.notes,
        shippingAddress1: orders.shippingAddress1,
        shippingAddress2: orders.shippingAddress2,
        shippingCity: orders.shippingCity,
        shippingState: orders.shippingState,
        shippingPostalCode: orders.shippingPostalCode,
        shippingLatitude: orders.shippingLatitude,
        shippingLongitude: orders.shippingLongitude,
        createdAt: orders.createdAt,
        customerName: user.name,
        customerPhone: user.phone,
        pickupId: pickupLocations.id,
        pickupName: pickupLocations.name,
        pickupAddress: pickupLocations.address,
        pickupInstructions: pickupLocations.instructions,
        pickupLatitude: pickupLocations.latitude,
        pickupLongitude: pickupLocations.longitude,
      })
      .from(orders)
      .leftJoin(user, eq(orders.userId, user.id))
      .leftJoin(pickupLocations, eq(orders.pickupLocationId, pickupLocations.id))
      .where(
        and(
          inArray(orders.deliveryStatus, VISIBLE_DELIVERY_STATUSES),
          or(
            // Delivery orders assigned to this driver
            and(eq(orders.orderType, 'delivery'), eq(orders.assignedDriverId, driverId)),
            // Pickup orders this driver may hand over
            and(
              eq(orders.orderType, 'pickup'),
              or(isNull(orders.assignedDriverId), eq(orders.assignedDriverId, driverId))
            )
          )
        )
      )
      .orderBy(desc(orders.createdAt))
      .limit(MAX_ORDERS);

    // One query for the items of all orders, grouped in memory.
    const orderIds = driverOrders.map((order) => order.id);
    const itemRows =
      orderIds.length > 0
        ? await db
            .select({
              id: orderItems.id,
              orderId: orderItems.orderId,
              productName: orderItems.productName,
              quantity: orderItems.quantity,
              price: orderItems.price,
              totalPrice: orderItems.totalPrice,
              sku: orderItems.sku,
              productImage: orderItems.productImage,
              addons: orderItems.addons,
            })
            .from(orderItems)
            .where(inArray(orderItems.orderId, orderIds))
        : [];

    const itemsByOrder = new Map<string, typeof itemRows>();
    for (const item of itemRows) {
      const list = itemsByOrder.get(item.orderId);
      if (list) list.push(item);
      else itemsByOrder.set(item.orderId, [item]);
    }

    const ordersWithItems = driverOrders.map((order) => {
      const isPickupOrder = order.orderType === 'pickup';

      return {
        id: order.id,
        orderNumber: order.orderNumber,
        userId: order.userId || '',
        orderType: order.orderType || 'delivery',
        items: (itemsByOrder.get(order.id) ?? []).map((item) => {
          const variation = readVariation(item.addons);
          return {
            id: item.id,
            productName: item.productName,
            quantity: item.quantity,
            price: toNumber(item.price),
            totalPrice: toNumber(item.totalPrice),
            selectedAttributes: variation.selectedAttributes,
            variantSku: variation.variantSku || item.sku || undefined,
            productImage: item.productImage || undefined,
          };
        }),
        total: toNumber(order.totalAmount),
        status: order.status,
        deliveryStatus: order.deliveryStatus || 'pending',
        paymentMethod: 'cod', // Default since paymentMethod field doesn't exist in schema
        paymentStatus: order.paymentStatus,
        orderNotes: order.notes,
        // For pickup orders, show pickup location; for delivery orders, show delivery address
        deliveryAddress: isPickupOrder
          ? {
              street: order.pickupAddress || 'Pickup Location',
              city: '',
              state: '',
              zipCode: '',
              instructions: order.pickupInstructions || '',
              latitude: toOptionalNumber(order.pickupLatitude),
              longitude: toOptionalNumber(order.pickupLongitude),
            }
          : {
              street: order.shippingAddress1 || '',
              city: order.shippingCity || '',
              state: order.shippingState || '',
              zipCode: order.shippingPostalCode || '',
              instructions: order.shippingAddress2 || '',
              latitude: toOptionalNumber(order.shippingLatitude),
              longitude: toOptionalNumber(order.shippingLongitude),
            },
        pickupLocation: isPickupOrder
          ? {
              id: order.pickupId || '',
              name: order.pickupName || 'Unknown Location',
              address: order.pickupAddress || '',
              instructions: order.pickupInstructions || '',
            }
          : undefined,
        createdAt: order.createdAt?.toISOString() || new Date().toISOString(),
        customerName: order.customerName || 'Customer',
        customerPhone: order.customerPhone || '',
      };
    });

    return NextResponse.json({
      success: true,
      orders: ordersWithItems,
    });
  } catch (error) {
    return serverError('driver/orders', error, 'Failed to fetch driver orders');
  }
}
