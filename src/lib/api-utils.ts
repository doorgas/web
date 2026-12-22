import { NextResponse } from 'next/server';

/**
 * Small helpers shared by the API route handlers: safe body parsing, input
 * validation and error responses that never leak internals.
 *
 * Every value taken from a request body or query string MUST be checked with
 * one of the `as*` helpers (or an explicit typeof check) before it is used in
 * a database query: JSON bodies can contain objects and arrays where a string
 * is expected.
 */

/** Read a JSON request body without throwing; anything unusable becomes {}. */
export async function readJsonObject(req: Request): Promise<Record<string, unknown>> {
  try {
    const body: unknown = await req.json();
    return typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** A trimmed, non-empty string of at most `maxLength` characters, otherwise null. */
export function asString(value: unknown, maxLength = 255): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text && text.length <= maxLength ? text : null;
}

/** Like asString, but an empty / missing value becomes '' and an over-long one is cut. */
export function asOptionalText(value: unknown, maxLength: number): string {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

/** A record id (UUIDs and the admin panel's id formats), otherwise null. */
export function asId(value: unknown): string | null {
  return typeof value === 'string' && ID_PATTERN.test(value) ? value : null;
}

/** A finite number within [min, max] (numeric strings are accepted), otherwise null. */
export function asNumber(value: unknown, min: number, max: number): number | null {
  const parsed =
    typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  return Number.isFinite(parsed) && parsed >= min && parsed <= max ? parsed : null;
}

/** An integer from a query-string / body value, clamped to [min, max]; `fallback` when unusable. */
export function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const parsed =
    typeof value === 'number' ? value : typeof value === 'string' ? Number.parseInt(value, 10) : NaN;
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(Math.trunc(parsed), min), max);
}

/** One of the allowed string values, otherwise null. */
export function asEnum<T extends string>(value: unknown, allowed: readonly T[]): T | null {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : null;
}

export function badRequest(message: string) {
  return NextResponse.json({ success: false, error: message }, { status: 400 });
}

export function notFound(message = 'Not found') {
  return NextResponse.json({ success: false, error: message }, { status: 404 });
}

export function conflict(message: string) {
  return NextResponse.json({ success: false, error: message }, { status: 409 });
}

/**
 * Log an unexpected error on the server and answer with a generic message.
 * Never put error.message, SQL or upstream response bodies into a response.
 */
export function serverError(scope: string, error: unknown, message = 'Internal server error') {
  console.error(`[${scope}]`, error);
  return NextResponse.json({ success: false, error: message }, { status: 500 });
}
