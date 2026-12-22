import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/api-auth';
import { serverError } from '@/lib/api-utils';
import { loadOrderSettings } from '@/lib/settings';

// GET - Fetch order settings (minimum order value and fees)
export async function GET() {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  try {
    // loadOrderSettings (cached) throws when the settings cannot be read, so a
    // database problem is answered with an error instead of made-up zero fees.
    const settings = await loadOrderSettings();
    return NextResponse.json({
      minimumOrderValue: settings.minimumOrderValue,
      deliveryFee: settings.deliveryFee,
      shippingFee: settings.shippingFee,
    });
  } catch (error) {
    return serverError('settings.order', error);
  }
}
