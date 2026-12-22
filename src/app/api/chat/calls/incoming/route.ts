import { NextResponse } from 'next/server';
import { and, desc, eq, gte, inArray } from 'drizzle-orm';
import { db } from '@/lib/db';
import { chatConversations, twilioCallSessions, user } from '@/lib/schema';
import { requireUser } from '@/lib/api-auth';
import { serverError } from '@/lib/api-utils';

/** A call rings for at most this long; older unanswered calls are ignored. */
const RING_TIMEOUT_MS = 60_000;

// GET /api/chat/calls/incoming - The call that is ringing for the signed-in user, if any.
// Polled by every signed-in tab, so the common "no call" case is one small query.
export async function GET() {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  try {
    const [call] = await db
      .select({
        id: twilioCallSessions.id,
        conversationId: twilioCallSessions.conversationId,
        callerId: twilioCallSessions.callerId,
        status: twilioCallSessions.status,
        createdAt: twilioCallSessions.createdAt,
      })
      .from(twilioCallSessions)
      .where(
        and(
          eq(twilioCallSessions.receiverId, auth.user.id),
          inArray(twilioCallSessions.status, ['ringing', 'initiated']),
          gte(twilioCallSessions.createdAt, new Date(Date.now() - RING_TIMEOUT_MS))
        )
      )
      .orderBy(desc(twilioCallSessions.createdAt))
      .limit(1);

    if (!call) return NextResponse.json({ call: null });

    const [callerRows, conversationRows] = await Promise.all([
      db.select({ name: user.name }).from(user).where(eq(user.id, call.callerId)).limit(1),
      db
        .select({ driverId: chatConversations.driverId })
        .from(chatConversations)
        .where(eq(chatConversations.id, call.conversationId))
        .limit(1),
    ]);

    const conversation = conversationRows[0];

    return NextResponse.json({
      call: {
        ...call,
        callerName: callerRows[0]?.name ?? null,
        // Decided by the server: only a conversation without a driver side is a support call.
        isSupport: !!conversation && conversation.driverId === null,
      },
    });
  } catch (error) {
    return serverError('chat/calls/incoming', error);
  }
}
