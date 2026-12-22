import { NextRequest, NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { drivers } from '@/lib/schema';
import { requireDriver } from '@/lib/api-auth';
import { asEnum, badRequest, notFound, readJsonObject, serverError } from '@/lib/api-utils';

const DRIVER_STATUSES = ['available', 'busy', 'offline'] as const;

/** Change the signed-in driver's own availability. */
export async function PUT(req: NextRequest) {
  const auth = await requireDriver();
  if (!auth.ok) return auth.response;

  try {
    const body = await readJsonObject(req);

    const status = asEnum(body.status, DRIVER_STATUSES);
    if (!status) {
      return badRequest('Invalid status. Must be available, busy, or offline');
    }

    const [result] = await db
      .update(drivers)
      .set({ status, updatedAt: new Date() })
      .where(eq(drivers.id, auth.driver.id));

    if (result.affectedRows !== 1) {
      return notFound('Driver not found');
    }

    return NextResponse.json({
      success: true,
      message: `Driver status updated to ${status}`,
    });
  } catch (error) {
    return serverError('driver/status', error, 'Failed to update driver status');
  }
}
