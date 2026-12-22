import { NextRequest, NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { user } from '@/lib/schema';
import { requireUser } from '@/lib/api-auth';
import { asNumber, badRequest, conflict, notFound, readJsonObject, serverError } from '@/lib/api-utils';
import { invalidateAuthUser } from '@/lib/auth-user';
import { isPhonePlaceholderEmail } from '@/lib/identifiers';

/** Editable text columns and their maximum length (see the `user` table). */
const TEXT_FIELDS = {
  name: 255,
  firstName: 100,
  lastName: 100,
  country: 100,
  city: 100,
  address: 255,
  state: 100,
  postalCode: 20,
} as const;

type TextField = keyof typeof TEXT_FIELDS;

const TEXT_FIELD_LABELS: Record<TextField, string> = {
  name: 'Name',
  firstName: 'First name',
  lastName: 'Last name',
  country: 'Country',
  city: 'City',
  address: 'Address',
  state: 'State',
  postalCode: 'Postal code',
};

const NOTIFICATION_FIELDS = {
  orderUpdates: 'notifyOrderUpdates',
  promotions: 'notifyPromotions',
  driverMessages: 'notifyDriverMessages',
} as const;

const PHONE_PATTERN = /^[+0-9()\-\s.]{0,20}$/;

const PHONE_LOCKED_MESSAGE =
  'Your phone number is used to sign in and cannot be changed here. Please contact support.';

// GET - Fetch the signed-in user's profile for the settings / checkout forms
export async function GET() {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  try {
    const [profile] = await db
      .select({
        id: user.id,
        name: user.name,
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.email,
        phone: user.phone,
        address: user.address,
        city: user.city,
        state: user.state,
        country: user.country,
        postalCode: user.postalCode,
        latitude: user.latitude,
        longitude: user.longitude,
        notifyOrderUpdates: user.notifyOrderUpdates,
        notifyPromotions: user.notifyPromotions,
        notifyDriverMessages: user.notifyDriverMessages,
      })
      .from(user)
      .where(eq(user.id, auth.user.id))
      .limit(1);

    if (!profile) {
      return notFound('User not found');
    }

    return NextResponse.json(
      {
        ...profile,
        // The number this session signed in with cannot be edited in the profile.
        phoneLocked: auth.user.signInMethod === 'phone-legacy',
      },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (error) {
    return serverError('settings.user.get', error);
  }
}

// PUT - Update the signed-in user's profile and notification settings
export async function PUT(request: NextRequest) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  try {
    const body = await readJsonObject(request);

    // Only the columns named below can ever be written; everything else in the
    // body (userType, status, emailVerified, otp, ...) is ignored.
    const updateData: Partial<typeof user.$inferInsert> = {};

    for (const field of Object.keys(TEXT_FIELDS) as TextField[]) {
      const value = body[field];
      if (value === undefined) continue;
      if (typeof value !== 'string') {
        return badRequest(`${TEXT_FIELD_LABELS[field]} must be text`);
      }
      const text = value.trim();
      if (text.length > TEXT_FIELDS[field]) {
        return badRequest(`${TEXT_FIELD_LABELS[field]} is too long (maximum ${TEXT_FIELDS[field]} characters)`);
      }
      updateData[field] = text;
    }

    if (body.latitude !== undefined || body.longitude !== undefined) {
      if (body.latitude === null && body.longitude === null) {
        updateData.latitude = null;
        updateData.longitude = null;
      } else {
        const latitude = asNumber(body.latitude, -90, 90);
        const longitude = asNumber(body.longitude, -180, 180);
        if (latitude === null || longitude === null) {
          return badRequest('Invalid location');
        }
        updateData.latitude = latitude.toFixed(8);
        updateData.longitude = longitude.toFixed(8);
      }
    }

    if (body.notifications !== undefined) {
      const notifications = body.notifications;
      if (typeof notifications !== 'object' || notifications === null || Array.isArray(notifications)) {
        return badRequest('Invalid notification settings');
      }
      const values = notifications as Record<string, unknown>;
      for (const key of Object.keys(NOTIFICATION_FIELDS) as Array<keyof typeof NOTIFICATION_FIELDS>) {
        const value = values[key];
        if (value === undefined) continue;
        if (typeof value !== 'boolean') {
          return badRequest('Invalid notification settings');
        }
        updateData[NOTIFICATION_FIELDS[key]] = value;
      }
    }

    let submittedPhone: string | undefined;
    if (body.phone !== undefined) {
      if (typeof body.phone !== 'string') {
        return badRequest('Phone number must be text');
      }
      submittedPhone = body.phone.trim();
      if (!PHONE_PATTERN.test(submittedPhone)) {
        return badRequest('Please enter a valid phone number');
      }
    }

    if (body.email !== undefined && typeof body.email !== 'string') {
      return badRequest('Email address cannot be changed');
    }

    const [current] = await db
      .select({ email: user.email, phone: user.phone, emailVerified: user.emailVerified })
      .from(user)
      .where(eq(user.id, auth.user.id))
      .limit(1);

    if (!current) {
      return notFound('User not found');
    }

    // The email address identifies the account and is not editable here. Forms
    // that still send the stored value unchanged keep working.
    if (typeof body.email === 'string' && body.email.trim().toLowerCase() !== current.email.toLowerCase()) {
      return badRequest('Email address cannot be changed');
    }

    if (submittedPhone !== undefined && submittedPhone !== (current.phone ?? '').trim()) {
      const method = auth.user.signInMethod;
      // An account that can still be signed in to through the number on file:
      // a real (non-placeholder) address that was never verified.
      const phoneCanSignIn = !isPhonePlaceholderEmail(current.email) && current.emailVerified === null;

      if (method === 'phone-legacy') {
        return conflict(PHONE_LOCKED_MESSAGE);
      }

      if (phoneCanSignIn) {
        if (method === 'email' || method === 'oauth') {
          // This session proved ownership of the address, so record that. From
          // now on the account is found by its address only: a number typed in
          // here can never become a way to sign in.
          updateData.emailVerified = new Date();
        } else {
          // Any other session: do not let the number change while it could
          // still be used to sign in.
          return conflict(PHONE_LOCKED_MESSAGE);
        }
      }

      updateData.phone = submittedPhone;
    }

    if (Object.keys(updateData).length === 0) {
      return NextResponse.json({ success: true, message: 'Profile updated successfully' });
    }

    updateData.updatedAt = new Date();

    await db.update(user).set(updateData).where(eq(user.id, auth.user.id));

    invalidateAuthUser(auth.user.id);

    return NextResponse.json({ success: true, message: 'Profile updated successfully' });
  } catch (error) {
    return serverError('settings.user.update', error);
  }
}
