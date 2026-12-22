import { NextRequest, NextResponse } from 'next/server';
import { and, desc, eq, inArray, lt, or } from 'drizzle-orm';
import { v4 as uuidv4 } from 'uuid';
import { db } from '@/lib/db';
import { chatConversations, drivers, orders, twilioCallSessions } from '@/lib/schema';
import { forbidden, requireUser } from '@/lib/api-auth';
import { asEnum, asId, badRequest, conflict, notFound, readJsonObject, serverError } from '@/lib/api-utils';
import { rateLimit, tooManyRequests } from '@/lib/rate-limit';

/** An unanswered call stops ringing after this long. */
const RING_TIMEOUT_MS = 60_000;
const MAX_CALL_SECONDS = 4 * 60 * 60;
const CLOSED_ORDER_STATUSES = ['completed', 'cancelled'];
const RINGING_STATUSES = ['ringing', 'initiated'];

/** The conversation, only when the user is one of its two parties. */
async function findConversationForMember(conversationId: string, userId: string) {
  const [conversation] = await db
    .select({
      id: chatConversations.id,
      customerId: chatConversations.customerId,
      driverId: chatConversations.driverId,
      orderId: chatConversations.orderId,
      isActive: chatConversations.isActive,
    })
    .from(chatConversations)
    .where(
      and(
        eq(chatConversations.id, conversationId),
        or(eq(chatConversations.customerId, userId), eq(chatConversations.driverId, userId))
      )
    )
    .limit(1);
  return conversation ?? null;
}

/** A driver / customer conversation closes with its order; support conversations stay open. */
async function isConversationClosed(conversation: {
  driverId: string | null;
  orderId: string | null;
  isActive: boolean | null;
}) {
  if (conversation.isActive === false) return true;
  if (!conversation.driverId || !conversation.orderId) return false;

  const [order] = await db
    .select({
      status: orders.status,
      orderType: orders.orderType,
      assignedDriverId: orders.assignedDriverId,
      driverUserId: drivers.userId,
    })
    .from(orders)
    .leftJoin(drivers, eq(drivers.id, orders.assignedDriverId))
    .where(eq(orders.id, conversation.orderId))
    .limit(1);
  if (!order || CLOSED_ORDER_STATUSES.includes(order.status)) return true;

  // The driver of this conversation must still be the one handling the order
  // (an unassigned pickup order is handled by whichever driver opened the chat).
  return order.assignedDriverId ? order.driverUserId !== conversation.driverId : order.orderType !== 'pickup';
}

// GET /api/chat/calls?conversationId=xxx - Recent calls of a conversation
export async function GET(request: NextRequest) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  try {
    const conversationId = asId(request.nextUrl.searchParams.get('conversationId'));
    if (!conversationId) return badRequest('Conversation ID is required');

    const conversation = await findConversationForMember(conversationId, auth.user.id);
    if (!conversation) return notFound('Conversation not found');

    const calls = await db
      .select({
        id: twilioCallSessions.id,
        conversationId: twilioCallSessions.conversationId,
        callerId: twilioCallSessions.callerId,
        receiverId: twilioCallSessions.receiverId,
        callType: twilioCallSessions.callType,
        status: twilioCallSessions.status,
        startedAt: twilioCallSessions.startedAt,
        endedAt: twilioCallSessions.endedAt,
        duration: twilioCallSessions.duration,
        createdAt: twilioCallSessions.createdAt,
      })
      .from(twilioCallSessions)
      .where(eq(twilioCallSessions.conversationId, conversationId))
      .orderBy(desc(twilioCallSessions.createdAt))
      .limit(50);

    return NextResponse.json(calls);
  } catch (error) {
    return serverError('chat/calls GET', error);
  }
}

// POST /api/chat/calls - Start a call in a conversation the user is part of
export async function POST(request: NextRequest) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const callerId = auth.user.id;

  try {
    const limited = rateLimit(`chat-call:${callerId}`, 6, 60_000);
    if (!limited.ok) return tooManyRequests(limited.retryAfterSeconds);

    const body = await readJsonObject(request);
    const conversationId = asId(body.conversationId);
    if (!conversationId) return badRequest('Conversation ID is required');

    const callType = body.callType === undefined ? 'voice' : asEnum(body.callType, ['voice', 'video'] as const);
    if (!callType) return badRequest('Invalid call type');

    const conversation = await findConversationForMember(conversationId, callerId);
    if (!conversation) return notFound('Conversation not found');

    if (await isConversationClosed(conversation)) {
      return forbidden('This conversation is closed');
    }

    const otherParty = conversation.customerId === callerId ? conversation.driverId : conversation.customerId;
    if (otherParty === callerId) return badRequest('You cannot call yourself');

    // Support conversations have no driver side: 'support_team' lets any agent pick up.
    const receiverId = otherParty || 'support_team';

    const outcome = await db.transaction(async (tx) => {
      // Serialise call starts per conversation: only one call may be live at a time.
      await tx
        .select({ id: chatConversations.id })
        .from(chatConversations)
        .where(eq(chatConversations.id, conversationId))
        .for('update');

      const now = new Date();

      // Calls nobody answered within the ring timeout are missed, not "in progress".
      await tx
        .update(twilioCallSessions)
        .set({ status: 'missed', endedAt: now })
        .where(
          and(
            eq(twilioCallSessions.conversationId, conversationId),
            inArray(twilioCallSessions.status, RINGING_STATUSES),
            lt(twilioCallSessions.createdAt, new Date(now.getTime() - RING_TIMEOUT_MS))
          )
        );

      const liveCalls = await tx
        .select({
          id: twilioCallSessions.id,
          conversationId: twilioCallSessions.conversationId,
          callerId: twilioCallSessions.callerId,
          receiverId: twilioCallSessions.receiverId,
          callType: twilioCallSessions.callType,
          status: twilioCallSessions.status,
          startedAt: twilioCallSessions.startedAt,
          createdAt: twilioCallSessions.createdAt,
        })
        .from(twilioCallSessions)
        .where(
          and(
            eq(twilioCallSessions.conversationId, conversationId),
            inArray(twilioCallSessions.status, [...RINGING_STATUSES, 'answered'])
          )
        )
        .orderBy(desc(twilioCallSessions.createdAt))
        .limit(20);

      const ringing = liveCalls.find((call) => call.status !== 'answered');
      if (ringing) {
        // A second tap by the same caller gets the call that is already ringing.
        return ringing.callerId === callerId
          ? { kind: 'call' as const, call: ringing }
          : { kind: 'busy' as const };
      }

      // Starting a new call means an earlier answered one that was never
      // hung up (closed tab, lost connection) is over.
      for (const call of liveCalls) {
        const startedAt = call.startedAt ?? call.createdAt;
        const seconds = startedAt ? Math.round((now.getTime() - startedAt.getTime()) / 1000) : 0;
        await tx
          .update(twilioCallSessions)
          .set({ status: 'ended', endedAt: now, duration: Math.min(Math.max(seconds, 0), MAX_CALL_SECONDS) })
          .where(and(eq(twilioCallSessions.id, call.id), eq(twilioCallSessions.status, 'answered')));
      }

      const call = {
        id: uuidv4(),
        conversationId,
        callerId,
        receiverId,
        callType,
        status: 'ringing',
        createdAt: now,
      };
      await tx.insert(twilioCallSessions).values(call);

      return { kind: 'call' as const, call: { ...call, startedAt: null } };
    });

    if (outcome.kind === 'busy') return conflict('Call already in progress');

    return NextResponse.json(outcome.call);
  } catch (error) {
    return serverError('chat/calls POST', error);
  }
}
