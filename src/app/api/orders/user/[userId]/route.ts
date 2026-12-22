import { NextRequest, NextResponse } from 'next/server';
import { desc, eq, inArray } from 'drizzle-orm';
import { db } from '@/lib/db';
import { orders, orderItems, user, drivers, pickupLocations } from '@/lib/schema';
import { forbidden, requireUser } from '@/lib/api-auth';
import { serverError } from '@/lib/api-utils';
import { deepParseJSON } from '@/utils/jsonUtils';

/** The orders page shows the most recent orders; older history is not loaded. */
const MAX_ORDERS = 500;

type ItemRow = {
  id: string;
  orderId: string;
  productName: string;
  quantity: number;
  price: string;
  totalPrice: string;
  sku: string | null;
  productImage: string | null;
  addons: unknown;
};

function formatItem(item: ItemRow) {
  // Variation data is stored in the addons JSON field (sometimes double-encoded).
  let selectedAttributes: Record<string, string> | undefined;
  let variantSku: string | undefined;

  if (item.addons) {
    try {
      const addonData: unknown = deepParseJSON(item.addons);
      if (addonData && typeof addonData === 'object' && !Array.isArray(addonData)) {
        const data = addonData as { selectedAttributes?: unknown; variantSku?: unknown };
        if (
          data.selectedAttributes &&
          typeof data.selectedAttributes === 'object' &&
          !Array.isArray(data.selectedAttributes) &&
          Object.keys(data.selectedAttributes).length > 0
        ) {
          selectedAttributes = data.selectedAttributes as Record<string, string>;
        }
        if (typeof data.variantSku === 'string' && data.variantSku) {
          variantSku = data.variantSku;
        }
      }
    } catch {
      // Unreadable variation data: show the item without it.
    }
  }

  return {
    id: item.id,
    productName: item.productName,
    quantity: item.quantity,
    price: parseFloat(String(item.price)),
    totalPrice: parseFloat(String(item.totalPrice)),
    selectedAttributes,
    variantSku: variantSku || item.sku || undefined,
    productImage: item.productImage || undefined,
  };
}

// GET /api/orders/user/[userId] - the signed-in customer's own order history
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ userId: string }> }
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  // The id in the path is kept for the existing clients; it must be the caller's own.
  const { userId: requestedUserId } = await params;
  if (requestedUserId !== auth.user.id) return forbidden();
  const userId = auth.user.id;

  try {
    // Orders with their pickup location and assigned driver (+ the driver's user) in one query.
    const orderRows = await db
      .select({
        id: orders.id,
        orderNumber: orders.orderNumber,
        userId: orders.userId,
        totalAmount: orders.totalAmount,
        status: orders.status,
        orderType: orders.orderType,
        deliveryStatus: orders.deliveryStatus,
        paymentStatus: orders.paymentStatus,
        notes: orders.notes,
        shippingAddress1: orders.shippingAddress1,
        shippingCity: orders.shippingCity,
        shippingState: orders.shippingState,
        shippingPostalCode: orders.shippingPostalCode,
        deliveryInstructions: orders.deliveryInstructions,
        deliveryTime: orders.deliveryTime,
        createdAt: orders.createdAt,
        pickupId: pickupLocations.id,
        pickupName: pickupLocations.name,
        pickupAddress: pickupLocations.address,
        pickupInstructions: pickupLocations.instructions,
        driverId: drivers.id,
        driverUserId: drivers.userId,
        driverVehicleType: drivers.vehicleType,
        driverVehiclePlateNumber: drivers.vehiclePlateNumber,
        driverStatus: drivers.status,
        driverAccountId: user.id,
        driverName: user.name,
        driverPhone: user.phone,
      })
      .from(orders)
      .leftJoin(pickupLocations, eq(orders.pickupLocationId, pickupLocations.id))
      .leftJoin(drivers, eq(orders.assignedDriverId, drivers.id))
      .leftJoin(user, eq(drivers.userId, user.id))
      .where(eq(orders.userId, userId))
      .orderBy(desc(orders.createdAt), desc(orders.id))
      .limit(MAX_ORDERS);

    // All items of those orders in one query, grouped in memory.
    const itemsByOrder = new Map<string, ItemRow[]>();
    if (orderRows.length > 0) {
      const itemRows = await db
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
        .where(
          inArray(
            orderItems.orderId,
            orderRows.map((order) => order.id)
          )
        );

      for (const item of itemRows) {
        const list = itemsByOrder.get(item.orderId);
        if (list) list.push(item);
        else itemsByOrder.set(item.orderId, [item]);
      }
    }

    const result = orderRows.map((order) => {
      const orderType = order.orderType || 'delivery';

      // A driver without a user account is treated as "no driver".
      const assignedDriver =
        order.driverId && order.driverAccountId
          ? {
              id: order.driverId,
              userId: order.driverUserId, // user id, used to start a chat
              name: order.driverName || 'Unknown Driver',
              phone: order.driverPhone || '',
              vehicleType: order.driverVehicleType || 'Vehicle',
              vehiclePlateNumber: order.driverVehiclePlateNumber || '',
              status: order.driverStatus || 'offline',
              rating: 4.8, // placeholder: drivers have no rating column yet
            }
          : null;

      return {
        id: order.id,
        orderNumber: order.orderNumber,
        userId: order.userId,
        items: (itemsByOrder.get(order.id) ?? []).map(formatItem),
        total: parseFloat(String(order.totalAmount)),
        status: order.status,
        orderType,
        deliveryStatus: order.deliveryStatus,
        paymentMethod: 'cod', // the schema has no payment method column
        paymentStatus: order.paymentStatus,
        orderNotes: order.notes,
        deliveryAddress:
          orderType !== 'pickup'
            ? {
                street: order.shippingAddress1 || '',
                city: order.shippingCity || '',
                state: order.shippingState || '',
                zipCode: order.shippingPostalCode || '',
                instructions: order.deliveryInstructions || '',
              }
            : undefined,
        pickupLocation:
          orderType === 'pickup' && order.pickupId
            ? {
                id: order.pickupId,
                name: order.pickupName,
                address: order.pickupAddress,
                instructions: order.pickupInstructions || '',
              }
            : undefined,
        createdAt: order.createdAt ? order.createdAt.toISOString() : '',
        eta: order.deliveryTime || null,
        assignedDriver,
        loyaltyPointsEarned: 0,
      };
    });

    return NextResponse.json({ success: true, orders: result });
  } catch (error) {
    return serverError('orders/user', error, 'Failed to fetch orders');
  }
}
