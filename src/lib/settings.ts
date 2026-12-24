import { and, eq, inArray } from 'drizzle-orm';
import { db } from '@/lib/db';
import { dbConnectionSettings } from '@/lib/db-config';
import { settings } from '@/lib/schema';

/**
 * Store settings (fees, loyalty programme, delivery/shipping switches) live in
 * the `settings` key/value table and are edited from the admin panel.
 *
 * They are read on almost every page, so values are cached per server instance
 * for a short time. Code that must not act on stale values (order placement)
 * passes `{ fresh: true }`.
 */

const CACHE_TTL_MS = 30_000;

type Entry = { value: string | undefined; expires: number };
const cache = new Map<string, Entry>();

export function isDatabaseConfigured(): boolean {
  return dbConnectionSettings().missing.length === 0;
}

export interface SettingsReadOptions {
  /** Bypass the cache and read the current values from the database. */
  fresh?: boolean;
  /** Only return rows whose is_active flag is set (deactivated rows read as missing). */
  activeOnly?: boolean;
}

/** Read raw setting values by key. Missing keys are returned as undefined. */
export async function getSettingValues<K extends string>(
  keys: readonly K[],
  options: SettingsReadOptions = {}
): Promise<Record<K, string | undefined>> {
  const now = Date.now();
  const result = {} as Record<K, string | undefined>;
  const missing: K[] = [];
  const cacheKey = (key: string) => (options.activeOnly ? `active:${key}` : key);

  for (const key of keys) {
    const hit = options.fresh ? undefined : cache.get(cacheKey(key));
    if (hit && hit.expires > now) {
      result[key] = hit.value;
    } else {
      missing.push(key);
    }
  }

  if (missing.length > 0) {
    const rows = await db
      .select({ key: settings.key, value: settings.value })
      .from(settings)
      .where(
        options.activeOnly
          ? and(inArray(settings.key, missing), eq(settings.isActive, true))
          : inArray(settings.key, missing)
      );

    const found = new Map(rows.map((row) => [row.key, row.value]));
    for (const key of missing) {
      const value = found.get(key);
      cache.set(cacheKey(key), { value, expires: now + CACHE_TTL_MS });
      result[key] = value;
    }
  }

  return result;
}

/**
 * Parse a numeric setting the way this app always has: a missing, unparsable
 * or zero value means "use the default" (`Number(value) || fallback`). Negative
 * values make no sense for any of these settings and also become the default.
 */
const toNumber = (value: string | undefined, fallback: number): number => {
  const parsed = parseFloat(value ?? '');
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

// ---------------------------------------------------------------------------
// Loyalty programme
// ---------------------------------------------------------------------------

export interface LoyaltySettings {
  enabled: boolean;
  earningRate: number;
  earningBasis: string;
  redemptionValue: number;
  expiryMonths: number;
  minimumOrder: number;
  maxRedemptionPercent: number;
  redemptionMinimum: number;
}

export const DEFAULT_LOYALTY_SETTINGS: LoyaltySettings = {
  enabled: true,
  earningRate: 1,
  earningBasis: 'subtotal',
  redemptionValue: 0.01,
  expiryMonths: 12,
  minimumOrder: 0,
  maxRedemptionPercent: 50,
  redemptionMinimum: 100,
};

const LOYALTY_KEYS = [
  'loyalty_enabled',
  'points_earning_rate',
  'points_earning_basis',
  'points_redemption_value',
  'points_expiry_months',
  'points_minimum_order',
  'points_max_redemption_percent',
  'points_redemption_minimum',
] as const;

/**
 * Loyalty settings as stored. Throws when the database cannot be read, so
 * callers that move points or money never fall back to made-up defaults.
 */
export async function loadLoyaltySettings(options: SettingsReadOptions = {}): Promise<LoyaltySettings> {
  const values = await getSettingValues(LOYALTY_KEYS, options);

  return {
    enabled: values.loyalty_enabled === 'true',
    earningRate: toNumber(values.points_earning_rate, DEFAULT_LOYALTY_SETTINGS.earningRate),
    earningBasis: values.points_earning_basis || DEFAULT_LOYALTY_SETTINGS.earningBasis,
    redemptionValue: toNumber(values.points_redemption_value, DEFAULT_LOYALTY_SETTINGS.redemptionValue),
    expiryMonths: toNumber(values.points_expiry_months, DEFAULT_LOYALTY_SETTINGS.expiryMonths),
    minimumOrder: toNumber(values.points_minimum_order, DEFAULT_LOYALTY_SETTINGS.minimumOrder),
    maxRedemptionPercent: toNumber(
      values.points_max_redemption_percent,
      DEFAULT_LOYALTY_SETTINGS.maxRedemptionPercent
    ),
    redemptionMinimum: toNumber(values.points_redemption_minimum, DEFAULT_LOYALTY_SETTINGS.redemptionMinimum),
  };
}

/** Loyalty settings for display; falls back to the defaults if they cannot be read. */
export async function getLoyaltySettings(options: SettingsReadOptions = {}): Promise<LoyaltySettings> {
  if (!isDatabaseConfigured()) return { ...DEFAULT_LOYALTY_SETTINGS };
  try {
    return await loadLoyaltySettings(options);
  } catch (error) {
    console.error('Error fetching loyalty settings:', error);
    return { ...DEFAULT_LOYALTY_SETTINGS };
  }
}

// ---------------------------------------------------------------------------
// Order fees and minimum order value
// ---------------------------------------------------------------------------

export interface OrderSettings {
  minimumOrderValue: number;
  deliveryFee: number;
  shippingFee: number;
}

const ORDER_KEYS = ['order_minimum_order_value', 'order_delivery_fee', 'order_shipping_fee'] as const;

/** Order settings as stored. Throws when the database cannot be read. */
export async function loadOrderSettings(options: SettingsReadOptions = {}): Promise<OrderSettings> {
  const values = await getSettingValues(ORDER_KEYS, options);
  return {
    minimumOrderValue: toNumber(values.order_minimum_order_value, 0),
    deliveryFee: toNumber(values.order_delivery_fee, 0),
    shippingFee: toNumber(values.order_shipping_fee, 0),
  };
}

/** Order settings for display; falls back to zero fees if they cannot be read. */
export async function getOrderSettings(options: SettingsReadOptions = {}): Promise<OrderSettings> {
  const fallback: OrderSettings = { minimumOrderValue: 0, deliveryFee: 0, shippingFee: 0 };
  if (!isDatabaseConfigured()) return fallback;
  try {
    return await loadOrderSettings(options);
  } catch (error) {
    console.error('Error fetching order settings:', error);
    return fallback;
  }
}

// ---------------------------------------------------------------------------
// Delivery / shipping availability switches
// ---------------------------------------------------------------------------

export interface FulfilmentStatus {
  enabled: boolean;
  message: string;
  timestamp: string;
}

async function getFulfilmentStatus(
  kind: 'delivery' | 'shipping',
  options: SettingsReadOptions
): Promise<FulfilmentStatus> {
  const label = kind === 'delivery' ? 'Delivery' : 'Shipping';
  const timestamp = new Date().toISOString();

  // Unavailable is the safe default whenever the real state is unknown.
  if (!isDatabaseConfigured()) {
    return { enabled: false, message: `${label} is currently unavailable. Please contact support.`, timestamp };
  }

  try {
    const enabledKey = `${kind}_enabled`;
    const messageKey = `${kind}_message`;
    const values = await getSettingValues([enabledKey, messageKey], options);
    return {
      enabled: values[enabledKey] === 'true',
      message: values[messageKey] || `${label} is currently unavailable.`,
      timestamp,
    };
  } catch (error) {
    console.error(`Error fetching ${kind} status from database:`, error);
    return { enabled: false, message: `${label} is currently unavailable due to a system error.`, timestamp };
  }
}

export function getDeliveryStatus(options: SettingsReadOptions = {}): Promise<FulfilmentStatus> {
  return getFulfilmentStatus('delivery', options);
}

export function getShippingStatus(options: SettingsReadOptions = {}): Promise<FulfilmentStatus> {
  return getFulfilmentStatus('shipping', options);
}

// ---------------------------------------------------------------------------
// Inventory
// ---------------------------------------------------------------------------

/** Whether stock is tracked and enforced when orders are placed. */
export async function isStockManagementEnabled(options: SettingsReadOptions = {}): Promise<boolean> {
  const values = await getSettingValues(['stock_management_enabled'], options);
  return values.stock_management_enabled === 'true';
}
