import { NextResponse } from 'next/server';
import { getSettingValues } from '@/lib/settings';

/**
 * Public branding of the store (name, logo, colours).
 *
 * This endpoint is intentionally reachable without a session: the sign-in page
 * needs the branding. It therefore returns ONLY the keys listed below and must
 * never be widened to other rows of the shared settings table.
 */
const PUBLIC_KEYS = [
  'store_name',
  'store_description',
  'appearance_logo_url',
  'appearance_background_color',
  'appearance_text_color',
  'logo_url',
  'background_color',
  'text_color',
] as const;

const MAX_VALUE_LENGTH = 2048;

// Always answered at request time (never pre-rendered at build time).
export const dynamic = 'force-dynamic';

// GET - Fetch public store settings (read-only)
export async function GET() {
  try {
    const values = await getSettingValues(PUBLIC_KEYS, { activeOnly: true });

    const branding: Partial<Record<(typeof PUBLIC_KEYS)[number], string>> = {};
    for (const key of PUBLIC_KEYS) {
      const value = values[key];
      if (typeof value === 'string' && value.length <= MAX_VALUE_LENGTH) {
        branding[key] = value;
      }
    }

    return NextResponse.json(branding, {
      headers: { 'Cache-Control': 'public, max-age=60, stale-while-revalidate=300' },
    });
  } catch (error) {
    console.error('[settings.store]', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
