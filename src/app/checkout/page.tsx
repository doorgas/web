import { redirect } from 'next/navigation';
import { eq } from 'drizzle-orm';
import { getSessionUser } from '@/lib/api-auth';
import { db } from '@/lib/db';
import { user } from '@/lib/schema';
import { getCustomerPoints } from '@/lib/loyalty';
import {
  getDeliveryStatus,
  getLoyaltySettings,
  getOrderSettings,
  getShippingStatus,
  isDatabaseConfigured,
} from '@/lib/settings';
import { CheckoutClientPage, type CheckoutProfile } from './checkout-client';

/** Contact details and saved address of the signed-in customer, to pre-fill the form. */
async function getCheckoutProfile(userId: string): Promise<CheckoutProfile | null> {
  if (!isDatabaseConfigured()) return null;

  try {
    const [row] = await db
      .select({
        name: user.name,
        email: user.email,
        phone: user.phone,
        address: user.address,
        city: user.city,
        state: user.state,
        postalCode: user.postalCode,
        latitude: user.latitude,
        longitude: user.longitude,
      })
      .from(user)
      .where(eq(user.id, userId))
      .limit(1);

    if (!row) return null;

    const coordinate = (value: string | null): number | null => {
      const parsed = value === null ? NaN : parseFloat(value);
      return Number.isFinite(parsed) ? parsed : null;
    };

    return {
      name: row.name ?? '',
      email: row.email ?? '',
      phone: row.phone ?? '',
      address: row.address ?? '',
      city: row.city ?? '',
      state: row.state ?? '',
      postalCode: row.postalCode ?? '',
      latitude: coordinate(row.latitude),
      longitude: coordinate(row.longitude),
    };
  } catch (error) {
    console.error('Error loading checkout profile:', error);
    return null;
  }
}

export default async function CheckoutPage() {
  const sessionUser = await getSessionUser();

  if (!sessionUser) {
    redirect('/register');
  }

  // Independent reads: run them together. Everything about the customer is
  // read for the signed-in user, never for an id supplied by the browser.
  const [loyaltySettings, customerPoints, orderSettings, shippingStatus, deliveryStatus, profile] =
    await Promise.all([
      getLoyaltySettings(),
      getCustomerPoints(sessionUser.id),
      getOrderSettings(),
      getShippingStatus(),
      getDeliveryStatus(),
      getCheckoutProfile(sessionUser.id),
    ]);

  return (
    <CheckoutClientPage
      loyaltySettings={loyaltySettings}
      customerPoints={customerPoints}
      orderSettings={orderSettings}
      shippingStatus={shippingStatus}
      deliveryStatus={deliveryStatus}
      profile={profile}
      user={{ id: sessionUser.id, name: sessionUser.name, email: sessionUser.email }}
    />
  );
}
