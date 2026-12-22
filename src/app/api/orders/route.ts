import { NextRequest, NextResponse } from 'next/server';
import { requireUser } from '@/lib/api-auth';
import { asEnum, asOptionalText, badRequest, readJsonObject, serverError } from '@/lib/api-utils';
import {
  ORDER_TYPES,
  parseAmount,
  parseContactName,
  parseContactPhone,
  parseDeliveryAddress,
  parseOrderLines,
  parsePoints,
  placeOrder,
  type OrderErrorCode,
} from '@/lib/order-service';

/**
 * Legacy order endpoint. The storefront places orders through the checkout
 * server action; this URL is kept for external clients and goes through the
 * same server-side pricing (lib/order-service.ts).
 *
 * Body: { items: [{ productId | id | product.id, variantId?, quantity }],
 *         orderType?, deliveryAddress?, pickupLocationId?, orderNotes?,
 *         pointsToRedeem? | pointsRedeemed?, total? }
 *
 * Prices, subtotals, fees and discounts in the body are ignored. `total`, if
 * sent, is only compared with the server's total: a mismatch refuses the order.
 */

// Failures that mean "the request is fine, but the current state of the shop
// or the account does not allow it" answer 409; malformed requests answer 400.
const CONFLICT_CODES: ReadonlySet<OrderErrorCode> = new Set<OrderErrorCode>([
  'PRICE_CHANGED',
  'ITEM_UNAVAILABLE',
  'INSUFFICIENT_STOCK',
  'INSUFFICIENT_POINTS',
  'ORDER_TYPE_UNAVAILABLE',
]);

export async function POST(req: NextRequest) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  try {
    const body = await readJsonObject(req);

    if (!Array.isArray(body.items) || body.items.length === 0) {
      return badRequest('Order items are required');
    }
    const lines = parseOrderLines(body.items);
    if (!lines) {
      return badRequest('Order items are not valid');
    }

    // Delivery is what this endpoint has always created.
    const orderType = body.orderType === undefined || body.orderType === null ? 'delivery' : asEnum(body.orderType, ORDER_TYPES);
    if (!orderType) {
      return badRequest('Invalid order type');
    }

    let deliveryAddress = null;
    if (orderType === 'delivery' || orderType === 'shipping') {
      deliveryAddress = parseDeliveryAddress(body.deliveryAddress);
      if (!deliveryAddress) {
        return badRequest('A delivery address is required');
      }
    }

    let pickupLocationId: string | null = null;
    if (orderType === 'pickup' && body.pickupLocationId !== undefined && body.pickupLocationId !== null && body.pickupLocationId !== '') {
      if (typeof body.pickupLocationId !== 'string' || body.pickupLocationId.length > 255) {
        return badRequest('Invalid pickup location');
      }
      pickupLocationId = body.pickupLocationId;
    }

    if (body.orderNotes !== undefined && body.orderNotes !== null && typeof body.orderNotes !== 'string') {
      return badRequest('Invalid order notes');
    }
    const orderNotes = asOptionalText(body.orderNotes, 2000);

    const pointsToRedeem = parsePoints(body.pointsToRedeem ?? body.pointsRedeemed);
    if (pointsToRedeem === null) {
      return badRequest('Invalid number of points');
    }

    const expectedTotal = parseAmount(body.total);
    if (expectedTotal === null && body.total !== undefined && body.total !== null && body.total !== '') {
      return badRequest('Invalid total');
    }

    const result = await placeOrder({
      userId: auth.user.id,
      lines,
      orderType,
      deliveryAddress,
      pickupLocationId,
      orderNotes,
      pointsToRedeem,
      expectedTotal,
      contactName: parseContactName(body.contactName),
      contactPhone: parseContactPhone(body.contactPhone),
      // This endpoint has always reserved stock when stock management is on.
      manageStock: true,
    });

    if (!result.success) {
      const payload = {
        success: false,
        error: result.message,
        code: result.code,
        ...(result.totals ? { totals: result.totals } : {}),
        ...(result.lines ? { lines: result.lines } : {}),
      };
      if (result.code === 'ACCOUNT_NOT_ACTIVE') {
        return NextResponse.json(payload, { status: 403 });
      }
      if (CONFLICT_CODES.has(result.code)) {
        return NextResponse.json(payload, { status: 409 });
      }
      return NextResponse.json(payload, { status: 400 });
    }

    // Only what a customer needs: no cost prices, no internal columns.
    return NextResponse.json(
      {
        success: true,
        id: result.orderId,
        orderId: result.orderId,
        orderNumber: result.orderNumber,
        status: 'pending',
        subtotal: result.totals.subtotal,
        deliveryFee: result.totals.deliveryFee,
        shippingFee: result.totals.shippingFee,
        pointsRedeemed: result.totals.pointsRedeemed,
        pointsDiscount: result.totals.pointsDiscount,
        total: result.totals.total,
        totalAmount: result.totals.total,
        pointsEarned: result.pointsEarned,
      },
      { status: 201 }
    );
  } catch (error) {
    return serverError('orders:create', error, 'Failed to create order');
  }
}
