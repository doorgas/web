import { randomBytes, randomUUID } from 'crypto';
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { db } from '@/lib/db';
import {
  loyaltyPointsHistory,
  orderItems,
  orders,
  pickupLocations,
  productInventory,
  productVariants,
  products,
  stockMovements,
  user,
  userLoyaltyPoints,
} from '@/lib/schema';
import { findLoyaltyAccount } from '@/lib/loyalty';
import {
  getSettingValues,
  isStockManagementEnabled,
  loadLoyaltySettings,
  loadOrderSettings,
  type LoyaltySettings,
} from '@/lib/settings';
import { normalizeProductImages, normalizeVariantOptions } from '@/utils/jsonUtils';

/**
 * Order placement.
 *
 * The browser only tells the server WHAT is being ordered (product, variant,
 * quantity), how it should be fulfilled and how many loyalty points to use.
 * Every amount — unit prices, subtotal, fees, points discount, total, points
 * earned — is calculated here from the database. Client supplied prices and
 * totals are used for one thing only: detecting that the customer was shown a
 * different total, in which case the order is refused and the client is told
 * the current prices.
 */

export const ORDER_TYPES = ['delivery', 'pickup', 'shipping'] as const;
export type OrderType = (typeof ORDER_TYPES)[number];

const MAX_LINES = 100;
const MAX_QUANTITY_PER_LINE = 999;
const MAX_ID_LENGTH = 255;

export type OrderErrorCode =
  | 'INVALID_REQUEST'
  | 'EMPTY_CART'
  | 'ITEM_UNAVAILABLE'
  | 'PRICE_CHANGED'
  | 'ORDER_TYPE_UNAVAILABLE'
  | 'MINIMUM_NOT_MET'
  | 'INVALID_ADDRESS'
  | 'INVALID_PICKUP_LOCATION'
  | 'POINTS_NOT_ALLOWED'
  | 'INSUFFICIENT_POINTS'
  | 'INSUFFICIENT_STOCK'
  | 'ACCOUNT_NOT_ACTIVE';

/** Current server-side price of one cart line, sent back when prices changed. */
export interface PricedLineSummary {
  productId: string;
  variantId: string | null;
  quantity: number;
  unitPrice: number;
}

export interface OrderTotals {
  subtotal: number;
  deliveryFee: number;
  shippingFee: number;
  pointsRedeemed: number;
  pointsDiscount: number;
  total: number;
}

export type PlaceOrderResult =
  | {
      success: true;
      orderId: string;
      orderNumber: string;
      pointsEarned: number;
      totals: OrderTotals;
    }
  | {
      success: false;
      code: OrderErrorCode;
      message: string;
      /** Present for PRICE_CHANGED: what the order costs right now. */
      lines?: PricedLineSummary[];
      totals?: OrderTotals;
    };

export interface OrderLineInput {
  productId: string;
  variantId: string | null;
  quantity: number;
  /** Variant options as displayed to the customer; only used as a fallback label. */
  selectedAttributes: Record<string, string>;
}

export interface DeliveryAddressInput {
  street: string;
  city: string;
  state: string;
  zipCode: string;
  latitude: number | null;
  longitude: number | null;
  instructions: string;
}

export interface PlaceOrderInput {
  userId: string;
  lines: OrderLineInput[];
  orderType: OrderType;
  deliveryAddress: DeliveryAddressInput | null;
  pickupLocationId: string | null;
  orderNotes: string;
  pointsToRedeem: number;
  /** The total the customer was shown, if the client sent one. */
  expectedTotal: number | null;
  /**
   * Who to contact about THIS order, as typed at checkout. Stored on the order
   * only (the account is never changed); the account's values are the default.
   */
  contactName?: string | null;
  contactPhone?: string | null;
  /** Reserve and decrement inventory when stock management is switched on. */
  manageStock?: boolean;
}

class OrderError extends Error {
  constructor(
    public readonly code: OrderErrorCode,
    message: string
  ) {
    super(message);
    this.name = 'OrderError';
  }
}

// ---------------------------------------------------------------------------
// Input normalisation (everything arriving from the browser is untrusted)
// ---------------------------------------------------------------------------

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const asId = (value: unknown): string | null =>
  typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_LENGTH ? value : null;

const asText = (value: unknown, maxLength: number): string =>
  typeof value === 'string' ? value.trim().slice(0, maxLength) : '';

function asCoordinate(value: unknown, limit: number): number | null {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  if (!Number.isFinite(parsed) || Math.abs(parsed) > limit) return null;
  return parsed;
}

function sanitizeAttributes(value: unknown): Record<string, string> {
  const result: Record<string, string> = {};
  if (!isRecord(value)) return result;
  for (const [key, raw] of Object.entries(value).slice(0, 20)) {
    if (typeof raw !== 'string' && typeof raw !== 'number') continue;
    const name = key.trim().slice(0, 100);
    if (!name || name === '__proto__' || name === 'constructor' || name === 'prototype') continue;
    result[name] = String(raw).slice(0, 255);
  }
  return result;
}

/**
 * Turn the cart as sent by the browser into order lines. Accepts both cart
 * entries (`{ product: { id, variantId, ... }, quantity }`) and flat entries
 * (`{ id | productId, variantId, quantity }`). Returns null when the payload is
 * not a usable list of items.
 */
export function parseOrderLines(raw: unknown): OrderLineInput[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_LINES) return null;

  const merged = new Map<string, OrderLineInput>();

  for (const entry of raw) {
    if (!isRecord(entry)) return null;
    const product = isRecord(entry.product) ? entry.product : {};

    const productId = asId(product.id) ?? asId(entry.productId) ?? asId(entry.id);
    if (!productId) return null;

    const rawVariantId = entry.variantId ?? product.variantId;
    const variantId = rawVariantId === undefined || rawVariantId === null || rawVariantId === '' ? null : asId(rawVariantId);
    if (rawVariantId !== undefined && rawVariantId !== null && rawVariantId !== '' && !variantId) return null;

    const quantity = entry.quantity === undefined ? 1 : entry.quantity;
    if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY_PER_LINE) {
      return null;
    }

    const key = `${productId}\u0000${variantId ?? ''}`;
    const existing = merged.get(key);
    if (existing) {
      existing.quantity += quantity;
      if (existing.quantity > MAX_QUANTITY_PER_LINE) return null;
    } else {
      merged.set(key, {
        productId,
        variantId,
        quantity,
        selectedAttributes: sanitizeAttributes(product.selectedAttributes ?? entry.selectedAttributes),
      });
    }
  }

  return [...merged.values()];
}

/** Validate a delivery / shipping address sent by the browser. */
export function parseDeliveryAddress(raw: unknown): DeliveryAddressInput | null {
  if (!isRecord(raw)) return null;
  return {
    street: asText(raw.street, 255),
    city: asText(raw.city, 100),
    state: asText(raw.state, 100),
    zipCode: asText(raw.zipCode, 20),
    latitude: asCoordinate(raw.latitude, 90),
    longitude: asCoordinate(raw.longitude, 180),
    instructions: asText(raw.instructions, 2000),
  };
}

const CONTACT_PHONE_PATTERN = /^[+0-9()\-\s.]{5,20}$/;

/** Contact name typed at checkout: single-spaced text of at most 200 characters, otherwise null. */
export function parseContactName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const name = raw.replace(/\s+/g, ' ').trim();
  return name && name.length <= 200 ? name : null;
}

/** Contact phone typed at checkout; null when missing or not a phone number. */
export function parseContactPhone(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const phone = raw.trim();
  return CONTACT_PHONE_PATTERN.test(phone) ? phone : null;
}

/** Parse a non-negative whole number of loyalty points; null when malformed. */
export function parsePoints(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') return 0;
  const value = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
  if (!Number.isInteger(value) || value < 0 || value > 100_000_000) return null;
  return value;
}

/** Parse a money amount sent by the client; null when missing or malformed. */
export function parseAmount(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  const value = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
  if (!Number.isFinite(value) || value < 0 || value > 100_000_000) return null;
  return value;
}

// ---------------------------------------------------------------------------
// Money helpers (all arithmetic is done in integer cents)
// ---------------------------------------------------------------------------

const EPSILON = 1e-9;

function toCents(value: string | number | null | undefined): number {
  const amount = typeof value === 'number' ? value : parseFloat(value ?? '');
  if (!Number.isFinite(amount) || amount < 0) return NaN;
  return Math.round(amount * 100);
}

const fromCents = (cents: number): number => Math.round(cents) / 100;
const money = (cents: number): string => (Math.round(cents) / 100).toFixed(2);

// ---------------------------------------------------------------------------
// Pricing
// ---------------------------------------------------------------------------

interface PricedLine {
  input: OrderLineInput;
  productName: string;
  variantTitle: string | null;
  sku: string | null;
  image: string | null;
  unitCents: number;
  lineCents: number;
  costPrice: number | null;
  comparePrice: number | null;
  selectedAttributes: Record<string, string>;
}

async function priceLines(lines: OrderLineInput[]): Promise<PricedLine[]> {
  const productIds = [...new Set(lines.map((line) => line.productId))];
  const variantIds = [...new Set(lines.map((line) => line.variantId).filter((id): id is string => id !== null))];

  // Products ordered without a variant: for variable products we need to know
  // whether a variant could have been chosen.
  const productIdsWithoutVariant = [
    ...new Set(lines.filter((line) => line.variantId === null).map((line) => line.productId)),
  ];

  const [productRows, variantRows, activeVariantRows] = await Promise.all([
    db
      .select({
        id: products.id,
        name: products.name,
        sku: products.sku,
        price: products.price,
        comparePrice: products.comparePrice,
        costPrice: products.costPrice,
        images: products.images,
        isActive: products.isActive,
        outOfStock: products.outOfStock,
        productType: products.productType,
      })
      .from(products)
      .where(inArray(products.id, productIds)),
    variantIds.length > 0
      ? db
          .select({
            id: productVariants.id,
            productId: productVariants.productId,
            title: productVariants.title,
            sku: productVariants.sku,
            price: productVariants.price,
            comparePrice: productVariants.comparePrice,
            costPrice: productVariants.costPrice,
            image: productVariants.image,
            variantOptions: productVariants.variantOptions,
            isActive: productVariants.isActive,
            outOfStock: productVariants.outOfStock,
          })
          .from(productVariants)
          .where(inArray(productVariants.id, variantIds))
      : Promise.resolve([]),
    productIdsWithoutVariant.length > 0
      ? db
          .select({ productId: productVariants.productId })
          .from(productVariants)
          .where(
            and(
              inArray(productVariants.productId, productIdsWithoutVariant),
              or(eq(productVariants.isActive, true), isNull(productVariants.isActive))
            )
          )
          .groupBy(productVariants.productId)
      : Promise.resolve([]),
  ]);

  const productById = new Map(productRows.map((row) => [row.id, row]));
  const variantById = new Map(variantRows.map((row) => [row.id, row]));
  const productsWithActiveVariants = new Set(activeVariantRows.map((row) => row.productId));

  return lines.map((line) => {
    const product = productById.get(line.productId);
    if (!product || product.isActive === false) {
      throw new OrderError(
        'ITEM_UNAVAILABLE',
        'An item in your cart is no longer available. Please remove it from your cart and try again.'
      );
    }

    const unavailable = () =>
      new OrderError(
        'ITEM_UNAVAILABLE',
        `"${product.name}" is no longer available. Please remove it from your cart and try again.`
      );
    const soldOut = () =>
      new OrderError(
        'ITEM_UNAVAILABLE',
        `"${product.name}" is out of stock. Please remove it from your cart and try again.`
      );

    let unitCents: number;
    let variantTitle: string | null = null;
    let sku = product.sku ?? null;
    let image: string | null = null;
    let costSource: string | null = product.costPrice ?? null;
    let compareSource: string | null = product.comparePrice ?? null;
    let attributes: Record<string, string> = {};

    if (line.variantId) {
      const variant = variantById.get(line.variantId);
      if (!variant || variant.productId !== product.id || variant.isActive === false) throw unavailable();
      if (variant.outOfStock === true) throw soldOut();

      // Same rule as the product page: a variant without its own price sells at the product price.
      const variantCents = toCents(variant.price);
      unitCents = variantCents > 0 ? variantCents : toCents(product.price);
      variantTitle = variant.title ?? null;
      sku = variant.sku ?? sku;
      image = variant.image ?? null;
      costSource = variant.costPrice ?? null;
      compareSource = variant.comparePrice ?? null;

      const stored = normalizeVariantOptions(variant.variantOptions);
      attributes = Object.keys(stored).length > 0 ? stored : line.selectedAttributes;
    } else {
      // A variable product is sold per variant: the line has to say which one.
      // Only a variable product without any active variant falls back to the
      // product's own price.
      if (product.productType === 'variable' && productsWithActiveVariants.has(product.id)) {
        throw new OrderError(
          'ITEM_UNAVAILABLE',
          `Please choose an option for "${product.name}": remove it from your cart and add it again from the product page.`
        );
      }
      if (product.productType !== 'variable' && product.outOfStock === true) throw soldOut();
      unitCents = toCents(product.price);
    }

    if (!Number.isFinite(unitCents)) throw unavailable();

    if (!image) {
      image = normalizeProductImages(product.images)[0] ?? null;
    }

    const cost = costSource !== null ? parseFloat(costSource) : NaN;
    const compare = compareSource !== null ? parseFloat(compareSource) : NaN;

    return {
      input: line,
      productName: product.name,
      variantTitle,
      sku,
      image: typeof image === 'string' ? image.slice(0, 500) : null,
      unitCents,
      lineCents: unitCents * line.quantity,
      costPrice: Number.isFinite(cost) && cost > 0 ? cost : null,
      comparePrice: Number.isFinite(compare) && compare > 0 ? compare : null,
      selectedAttributes: sanitizeAttributes(attributes),
    };
  });
}

interface Redemption {
  points: number;
  discountCents: number;
}

/**
 * How many points may be used on an order and what they are worth. Mirrors the
 * rules shown on the checkout form: the programme must be enabled, the order
 * must reach the programme minimum, at least `redemptionMinimum` points must be
 * used, and the discount is capped at `maxRedemptionPercent` of the subtotal.
 */
function calculateRedemption(
  requestedPoints: number,
  subtotalCents: number,
  availablePoints: number,
  loyalty: LoyaltySettings
): Redemption {
  if (requestedPoints <= 0) return { points: 0, discountCents: 0 };

  if (!loyalty.enabled || loyalty.redemptionValue <= 0) {
    throw new OrderError('POINTS_NOT_ALLOWED', 'Loyalty points cannot be redeemed at the moment.');
  }
  if (subtotalCents < toCents(loyalty.minimumOrder)) {
    throw new OrderError(
      'POINTS_NOT_ALLOWED',
      `A minimum order of $${loyalty.minimumOrder.toFixed(2)} is required to redeem points.`
    );
  }
  if (requestedPoints > availablePoints) {
    throw new OrderError('INSUFFICIENT_POINTS', 'You do not have enough points for this redemption.');
  }

  const percent = Math.min(Math.max(loyalty.maxRedemptionPercent, 0), 100);
  const maxDiscountCents = Math.floor((subtotalCents * percent) / 100 + EPSILON);
  const maxPointsByCap = Math.floor(maxDiscountCents / 100 / loyalty.redemptionValue + EPSILON);

  const points = Math.min(requestedPoints, maxPointsByCap);
  if (points <= 0) {
    throw new OrderError('POINTS_NOT_ALLOWED', 'Points cannot be redeemed on this order.');
  }
  if (points < loyalty.redemptionMinimum) {
    throw new OrderError(
      'POINTS_NOT_ALLOWED',
      `A minimum of ${loyalty.redemptionMinimum} points is required for redemption.`
    );
  }

  const discountCents = Math.min(Math.round(points * loyalty.redemptionValue * 100), maxDiscountCents, subtotalCents);
  return { points, discountCents };
}

function newOrderNumber(): string {
  const suffix = randomBytes(4).toString('hex').slice(0, 5).toUpperCase();
  return `ORD-${Date.now()}-${suffix}`;
}

const splitName = (name: string | null) => {
  const parts = (name ?? '').trim().split(/\s+/).filter(Boolean);
  return {
    first: parts[0]?.slice(0, 100) || null,
    last: parts.slice(1).join(' ').slice(0, 100) || null,
  };
};

// ---------------------------------------------------------------------------
// Placement
// ---------------------------------------------------------------------------

export async function placeOrder(input: PlaceOrderInput): Promise<PlaceOrderResult> {
  try {
    return await placeOrderOrThrow(input);
  } catch (error) {
    if (error instanceof OrderError) {
      return { success: false, code: error.code, message: error.message };
    }
    throw error;
  }
}

async function placeOrderOrThrow(input: PlaceOrderInput): Promise<PlaceOrderResult> {
  const { userId, orderType } = input;

  if (input.lines.length === 0) {
    throw new OrderError('EMPTY_CART', 'Your cart is empty.');
  }

  // --- Everything that can be checked before touching any balance ----------
  const [pricedLines, orderSettings, loyalty, switches] = await Promise.all([
    priceLines(input.lines),
    loadOrderSettings({ fresh: true }),
    loadLoyaltySettings({ fresh: true }),
    getSettingValues(['delivery_enabled', 'shipping_enabled'] as const, { fresh: true }),
  ]);

  if (orderType === 'delivery' && switches.delivery_enabled !== 'true') {
    throw new OrderError('ORDER_TYPE_UNAVAILABLE', 'Delivery is currently unavailable. Please choose another option.');
  }
  if (orderType === 'shipping' && switches.shipping_enabled !== 'true') {
    throw new OrderError('ORDER_TYPE_UNAVAILABLE', 'Shipping is currently unavailable. Please choose another option.');
  }

  const subtotalCents = pricedLines.reduce((sum, line) => sum + line.lineCents, 0);
  if (!Number.isSafeInteger(subtotalCents) || subtotalCents > 99_999_999_99) {
    throw new OrderError('INVALID_REQUEST', 'This order is too large to be placed online.');
  }

  if (orderType === 'delivery' && subtotalCents < toCents(orderSettings.minimumOrderValue)) {
    throw new OrderError(
      'MINIMUM_NOT_MET',
      `Minimum order value is $${orderSettings.minimumOrderValue.toFixed(2)}. Current order: $${money(subtotalCents)}`
    );
  }

  const needsAddress = orderType === 'delivery' || orderType === 'shipping';
  const address = needsAddress ? input.deliveryAddress : null;
  if (needsAddress && (!address || !address.street)) {
    throw new OrderError('INVALID_ADDRESS', 'Please enter the address for your order.');
  }

  let pickupLocationId: string | null = null;
  if (orderType === 'pickup' && input.pickupLocationId) {
    const [location] = await db
      .select({ id: pickupLocations.id })
      .from(pickupLocations)
      .where(and(eq(pickupLocations.id, input.pickupLocationId), eq(pickupLocations.isActive, true)))
      .limit(1);
    if (!location) {
      throw new OrderError('INVALID_PICKUP_LOCATION', 'The selected pickup location is not available.');
    }
    pickupLocationId = location.id;
  }

  const deliveryFeeCents = orderType === 'delivery' ? toCents(orderSettings.deliveryFee) : 0;
  const shippingFeeCents = orderType === 'shipping' ? toCents(orderSettings.shippingFee) : 0;
  const feeCents = deliveryFeeCents + shippingFeeCents;

  const stockManaged = input.manageStock === true && (await isStockManagementEnabled({ fresh: true }));

  const totalsFor = (redemption: Redemption): OrderTotals => ({
    subtotal: fromCents(subtotalCents),
    deliveryFee: fromCents(deliveryFeeCents),
    shippingFee: fromCents(shippingFeeCents),
    pointsRedeemed: redemption.points,
    pointsDiscount: fromCents(redemption.discountCents),
    total: fromCents(subtotalCents + feeCents - redemption.discountCents),
  });

  const lineSummaries: PricedLineSummary[] = pricedLines.map((line) => ({
    productId: line.input.productId,
    variantId: line.input.variantId,
    quantity: line.input.quantity,
    unitPrice: fromCents(line.unitCents),
  }));

  const orderId = randomUUID();
  const orderNumber = newOrderNumber();
  const now = new Date();

  // --- Money and points move together or not at all --------------------------
  const outcome = await db.transaction(async (tx) => {
    // Serialise concurrent checkouts of the same customer.
    const [customer] = await tx
      .select({ id: user.id, name: user.name, email: user.email, phone: user.phone, status: user.status })
      .from(user)
      .where(eq(user.id, userId))
      .for('update');

    if (!customer || customer.status !== 'approved') {
      throw new OrderError('ACCOUNT_NOT_ACTIVE', 'Your account cannot place orders at the moment.');
    }

    const loyaltyAccount = await findLoyaltyAccount(tx, userId);
    const availablePoints = loyaltyAccount?.availablePoints || 0;

    const redemption = calculateRedemption(input.pointsToRedeem, subtotalCents, availablePoints, loyalty);
    const totalCents = subtotalCents + feeCents - redemption.discountCents;

    // The customer must have been shown (within a cent) what they are about to be charged.
    if (input.expectedTotal !== null && Math.abs(toCents(input.expectedTotal) - totalCents) > 1) {
      return { priceChanged: true as const, totals: totalsFor(redemption) };
    }

    if (redemption.points > 0) {
      const [deducted] = await tx
        .update(userLoyaltyPoints)
        .set({
          availablePoints: sql`${userLoyaltyPoints.availablePoints} - ${redemption.points}`,
          totalPointsRedeemed: sql`COALESCE(${userLoyaltyPoints.totalPointsRedeemed}, 0) + ${redemption.points}`,
          lastRedeemedAt: now,
          updatedAt: now,
        })
        .where(
          and(
            eq(userLoyaltyPoints.id, loyaltyAccount!.id),
            sql`${userLoyaltyPoints.availablePoints} >= ${redemption.points}`
          )
        );
      if (deducted.affectedRows !== 1) {
        throw new OrderError('INSUFFICIENT_POINTS', 'You do not have enough points for this redemption.');
      }

      await tx.insert(loyaltyPointsHistory).values({
        id: randomUUID(),
        userId,
        orderId,
        transactionType: 'redeemed',
        status: 'available',
        points: -redemption.points,
        pointsBalance: availablePoints - redemption.points,
        description: `Redeemed ${redemption.points} points for $${money(redemption.discountCents)} discount`,
        orderAmount: money(totalCents),
        discountAmount: money(redemption.discountCents),
        expiresAt: null,
        isExpired: false,
        processedBy: userId,
        metadata: { source: 'checkout_redemption' },
        createdAt: now,
      });
    }

    const { first, last } = splitName(input.contactName || customer.name);

    await tx.insert(orders).values({
      id: orderId,
      orderNumber,
      userId,
      email: customer.email,
      phone: input.contactPhone || customer.phone || null,
      status: 'pending',
      paymentStatus: 'pending',
      fulfillmentStatus: 'pending',
      subtotal: money(subtotalCents),
      taxAmount: '0.00',
      shippingAmount: money(feeCents),
      discountAmount: money(redemption.discountCents),
      totalAmount: money(totalCents),
      currency: 'USD',

      orderType,
      pickupLocationId,

      assignedDriverId: null,
      deliveryStatus: 'pending',

      pointsToRedeem: redemption.points,
      pointsDiscountAmount: money(redemption.discountCents),

      billingFirstName: first,
      billingLastName: last,
      billingAddress1: address?.street || null,
      billingCity: address?.city || null,
      billingState: address?.state || null,
      billingPostalCode: address?.zipCode || null,
      billingCountry: 'US',

      shippingFirstName: first,
      shippingLastName: last,
      shippingAddress1: address?.street || null,
      shippingCity: address?.city || null,
      shippingState: address?.state || null,
      shippingPostalCode: address?.zipCode || null,
      shippingCountry: 'US',
      shippingLatitude: address?.latitude != null ? String(address.latitude) : null,
      shippingLongitude: address?.longitude != null ? String(address.longitude) : null,

      notes: input.orderNotes || null,
      deliveryInstructions: address?.instructions || null,
      createdAt: now,
      updatedAt: now,
    });

    await tx.insert(orderItems).values(
      pricedLines.map((line) => {
        const hasAttributes = Object.keys(line.selectedAttributes).length > 0;
        // Stored as a JSON string, the format existing readers of this column expect.
        const addonData = hasAttributes
          ? JSON.stringify({
              selectedAttributes: line.selectedAttributes,
              variantSku: line.input.variantId ? line.sku : null,
              addons: [],
            })
          : null;

        return {
          id: randomUUID(),
          orderId,
          productId: line.input.productId,
          variantId: line.input.variantId,
          productName: line.productName,
          variantTitle: line.variantTitle,
          sku: line.sku,
          quantity: line.input.quantity,
          price: money(line.unitCents),
          costPrice: line.costPrice !== null ? line.costPrice.toFixed(2) : null,
          comparePrice: line.comparePrice !== null ? line.comparePrice.toFixed(2) : null,
          totalPrice: money(line.lineCents),
          totalCost: line.costPrice !== null ? (line.costPrice * line.input.quantity).toFixed(2) : null,
          productImage: line.image,
          addons: addonData,
          createdAt: now,
        };
      })
    );

    if (stockManaged) {
      for (const line of pricedLines) {
        const { productId, variantId, quantity } = line.input;
        const [inventory] = await tx
          .select()
          .from(productInventory)
          .where(
            variantId
              ? and(eq(productInventory.productId, productId), eq(productInventory.variantId, variantId))
              : eq(productInventory.productId, productId)
          )
          .limit(1)
          .for('update');

        if (!inventory) {
          throw new OrderError('INSUFFICIENT_STOCK', `No inventory record found for ${line.productName}`);
        }
        const available = inventory.availableQuantity || 0;
        if (available < quantity) {
          throw new OrderError(
            'INSUFFICIENT_STOCK',
            `Insufficient stock for ${line.productName}. Available: ${available}, Requested: ${quantity}`
          );
        }

        const previousQuantity = inventory.quantity || 0;
        const newQuantity = Math.max(0, previousQuantity - quantity);

        await tx
          .update(productInventory)
          .set({ quantity: newQuantity, availableQuantity: available - quantity, updatedAt: now })
          .where(eq(productInventory.id, inventory.id));

        await tx.insert(stockMovements).values({
          id: randomUUID(),
          inventoryId: inventory.id,
          productId,
          variantId,
          movementType: 'out',
          quantity: -quantity,
          previousQuantity,
          newQuantity,
          reason: 'Order fulfillment',
          reference: orderNumber,
          notes: `Order item for order ${orderNumber}`,
          costPrice: line.costPrice !== null ? line.costPrice.toFixed(2) : null,
          processedBy: userId,
          createdAt: now,
        });
      }
    }

    // Points earned by this order stay "pending" until the order is completed.
    let pointsEarned = 0;
    if (loyalty.enabled) {
      const earnable = Math.floor((subtotalCents / 100) * loyalty.earningRate + EPSILON);
      if (earnable > 0 && subtotalCents >= toCents(loyalty.minimumOrder)) {
        pointsEarned = earnable;

        if (loyaltyAccount) {
          await tx
            .update(userLoyaltyPoints)
            .set({
              totalPointsEarned: sql`COALESCE(${userLoyaltyPoints.totalPointsEarned}, 0) + ${pointsEarned}`,
              pendingPoints: sql`COALESCE(${userLoyaltyPoints.pendingPoints}, 0) + ${pointsEarned}`,
              lastEarnedAt: now,
              updatedAt: now,
            })
            .where(eq(userLoyaltyPoints.id, loyaltyAccount.id));
        } else {
          await tx.insert(userLoyaltyPoints).values({
            id: randomUUID(),
            userId,
            totalPointsEarned: pointsEarned,
            totalPointsRedeemed: 0,
            availablePoints: 0,
            pendingPoints: pointsEarned,
            lastEarnedAt: now,
            lastRedeemedAt: null,
            createdAt: now,
            updatedAt: now,
          });
        }

        await tx.insert(loyaltyPointsHistory).values({
          id: randomUUID(),
          userId,
          orderId,
          transactionType: 'earned',
          status: 'pending',
          points: pointsEarned,
          pointsBalance: availablePoints - redemption.points,
          description: `Earned from order #${orderNumber}`,
          orderAmount: money(totalCents),
          discountAmount: null,
          expiresAt:
            loyalty.expiryMonths > 0
              ? new Date(now.getTime() + loyalty.expiryMonths * 30 * 24 * 60 * 60 * 1000)
              : null,
          isExpired: false,
          processedBy: null,
          metadata: {
            source: 'order_checkout',
            earningRate: loyalty.earningRate,
            earningBasis: loyalty.earningBasis,
          },
          createdAt: now,
        });
      }
    }

    // Remember the address for next time. Name, e-mail and phone identify the
    // account and are deliberately not changed from here.
    if (address) {
      await tx
        .update(user)
        .set({
          address: address.street || undefined,
          city: address.city || undefined,
          state: address.state || undefined,
          postalCode: address.zipCode || undefined,
          latitude: address.latitude != null ? String(address.latitude) : undefined,
          longitude: address.longitude != null ? String(address.longitude) : undefined,
          updatedAt: now,
        })
        .where(eq(user.id, userId));
    }

    return { priceChanged: false as const, totals: totalsFor(redemption), pointsEarned };
  });

  if (outcome.priceChanged) {
    return {
      success: false,
      code: 'PRICE_CHANGED',
      message: 'Prices or fees have changed since you opened this page. Please review your order and try again.',
      lines: lineSummaries,
      totals: outcome.totals,
    };
  }

  return {
    success: true,
    orderId,
    orderNumber,
    pointsEarned: outcome.pointsEarned,
    totals: outcome.totals,
  };
}
