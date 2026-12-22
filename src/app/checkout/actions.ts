'use server'

import { getSessionUser } from '@/lib/api-auth';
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
  type OrderTotals,
  type OrderType,
  type PricedLineSummary,
} from '@/lib/order-service';

/**
 * Every export of this file is a server action that any browser can call with
 * arbitrary arguments. Keep it to processCheckout: read helpers live in
 * '@/lib/settings' and '@/lib/loyalty'.
 */

type CheckoutFailureCode = OrderErrorCode | 'NOT_AUTHENTICATED' | 'SERVER_ERROR';

type CheckoutResult =
  | {
      success: true;
      orderId: string;
      orderNumber: string;
      total: number;
      pointsEarned: number;
      totals: OrderTotals;
    }
  | {
      success: false;
      code: CheckoutFailureCode;
      message: string;
      /** Present for PRICE_CHANGED: the current server-side unit prices. */
      lines?: PricedLineSummary[];
      totals?: OrderTotals;
    };

const MAX_JSON_FIELD_LENGTH = 200_000;

function textField(formData: FormData, name: string, maxLength: number): string | null {
  const value = formData.get(name);
  if (typeof value !== 'string' || value.length > maxLength) return null;
  return value;
}

function jsonField(formData: FormData, name: string): unknown {
  const text = textField(formData, name, MAX_JSON_FIELD_LENGTH);
  if (text === null || text === '') return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

const invalid = (message: string): CheckoutResult => ({ success: false, code: 'INVALID_REQUEST', message });

/**
 * Place the order for the signed-in customer.
 *
 * The form only says WHAT is ordered (product, variant, quantity), how it is
 * fulfilled, how many points to use and who to contact about this order (name
 * and phone, stored on the order only). Prices, fees, discounts, the e-mail
 * address and the totals all come from the database inside placeOrder; the
 * client's total is used only to detect that the customer was shown something
 * else.
 *
 * Expected failures are returned (not thrown): messages of thrown errors are
 * hidden from the browser in production builds.
 */
export async function processCheckout(formData: FormData): Promise<CheckoutResult> {
  try {
    const sessionUser = await getSessionUser();
    if (!sessionUser) {
      return {
        success: false,
        code: 'NOT_AUTHENTICATED',
        message: 'Your session has expired. Please sign in again to place your order.',
      };
    }

    if (!(formData instanceof FormData)) {
      return invalid('Your order could not be read. Please refresh the page and try again.');
    }

    const rawItems = jsonField(formData, 'items');
    if (Array.isArray(rawItems) && rawItems.length === 0) {
      return { success: false, code: 'EMPTY_CART', message: 'Your cart is empty.' };
    }
    const lines = parseOrderLines(rawItems);
    if (!lines) {
      return invalid('Your cart could not be read. Please review your cart and try again.');
    }

    const rawOrderType = formData.get('orderType');
    const orderType = ORDER_TYPES.find((type) => type === rawOrderType) as OrderType | undefined;
    if (!orderType) {
      return invalid('Please choose pickup, delivery or shipping.');
    }

    let deliveryAddress = null;
    if (orderType === 'delivery' || orderType === 'shipping') {
      deliveryAddress = parseDeliveryAddress(jsonField(formData, 'deliveryAddress'));
      if (!deliveryAddress) {
        return { success: false, code: 'INVALID_ADDRESS', message: 'Please enter the address for your order.' };
      }
    }

    let pickupLocationId: string | null = null;
    if (orderType === 'pickup') {
      const rawPickup = formData.get('pickupLocationId');
      if (rawPickup !== null && rawPickup !== '') {
        pickupLocationId = textField(formData, 'pickupLocationId', 255);
        if (!pickupLocationId) {
          return {
            success: false,
            code: 'INVALID_PICKUP_LOCATION',
            message: 'The selected pickup location is not available.',
          };
        }
      }
    }

    const pointsToRedeem = parsePoints(formData.get('pointsToRedeem'));
    if (pointsToRedeem === null) {
      return invalid('The number of points to redeem is not valid.');
    }

    const rawTotal = formData.get('total');
    const expectedTotal = parseAmount(rawTotal);
    if (expectedTotal === null && rawTotal !== null && rawTotal !== '') {
      return invalid('Your order total could not be read. Please refresh the page and try again.');
    }

    const orderNotes = (textField(formData, 'orderNotes', 20_000) ?? '').trim().slice(0, 2000);

    // Contact details for this order only; the account itself is not changed.
    const contactName = parseContactName(formData.get('contactName'));
    const rawContactPhone = formData.get('contactPhone');
    const contactPhone = parseContactPhone(rawContactPhone);
    if (typeof rawContactPhone === 'string' && rawContactPhone.trim() !== '' && !contactPhone) {
      return invalid('Please enter a valid phone number.');
    }

    const result = await placeOrder({
      userId: sessionUser.id,
      lines,
      orderType,
      deliveryAddress,
      pickupLocationId,
      orderNotes,
      pointsToRedeem,
      expectedTotal,
      contactName,
      contactPhone,
    });

    if (!result.success) {
      return {
        success: false,
        code: result.code,
        message: result.message,
        lines: result.lines,
        totals: result.totals,
      };
    }

    return {
      success: true,
      orderId: result.orderId,
      orderNumber: result.orderNumber,
      total: result.totals.total,
      pointsEarned: result.pointsEarned,
      totals: result.totals,
    };
  } catch (error) {
    console.error('[checkout] order placement failed:', error);
    return {
      success: false,
      code: 'SERVER_ERROR',
      message: 'We could not place your order. Please try again.',
    };
  }
}
