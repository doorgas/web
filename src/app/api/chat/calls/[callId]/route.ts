import { NextRequest, NextResponse } from 'next/server';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '@/lib/db';
import { chatConversations, twilioCallSessions, user } from '@/lib/schema';
import { forbidden, requireUser } from '@/lib/api-auth';
import { asEnum, asId, asNumber, badRequest, conflict, notFound, readJsonObject, serverError } from '@/lib/api-utils';

const MAX_CALL_SECONDS = 4 * 60 * 60;
/** Ring timeout (60 s) plus some slack for a tap that was already on its way. */
const ANSWER_WINDOW_MS = 120_000;
const RINGING_STATUSES = ['ringing', 'initiated'];

const callColumns = {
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
};

/** The call, only when the user is its caller or receiver ("not found" otherwise). */
async function findCallForParty(callId: string, userId: string) {
  const [call] = await db.select(callColumns).from(twilioCallSessions).where(eq(twilioCallSessions.id, callId)).limit(1);
  if (!call || (call.callerId !== userId && call.receiverId !== userId)) return null;
  return call;
}

// PATCH /api/chat/calls/[callId] - Answer, decline (missed) or end a call
//   ringing -> answered   receiver only
//   ringing -> missed     either party
//   ringing | answered -> ended   either party
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ callId: string }> }) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const userId = auth.user.id;

  try {
    const callId = asId((await params).callId);
    if (!callId) return notFound('Call not found');

    const body = await readJsonObject(request);
    const status = asEnum(body.status, ['answered', 'ended', 'missed'] as const);
    if (!status) return badRequest('Invalid status');

    let reportedDuration: number | null = null;
    if (body.duration !== undefined && body.duration !== null) {
      reportedDuration = asNumber(body.duration, 0, MAX_CALL_SECONDS);
      if (reportedDuration === null || !Number.isInteger(reportedDuration)) {
        return badRequest('Invalid duration');
      }
    }

    const call = await findCallForParty(callId, userId);
    if (!call) return notFound('Call not found');

    // Repeating a transition that already happened (both sides hang up) is fine.
    if (call.status === status) return NextResponse.json(call);

    const now = new Date();
    let allowedFrom: string[];
    let changes: { status: string; startedAt?: Date; endedAt?: Date; duration?: number };

    if (status === 'answered') {
      if (call.receiverId !== userId) return forbidden('Only the person being called can answer');
      if (!call.createdAt || now.getTime() - call.createdAt.getTime() > ANSWER_WINDOW_MS) {
        return conflict('This call is no longer available');
      }
      allowedFrom = RINGING_STATUSES;
      changes = { status, startedAt: now };
    } else if (status === 'missed') {
      allowedFrom = RINGING_STATUSES;
      changes = { status, endedAt: now };
    } else {
      allowedFrom = [...RINGING_STATUSES, 'answered'];
      // The duration is measured here; the client's value is only a fallback
      // for calls whose start was not recorded by this app.
      const measured =
        call.status === 'answered' && call.startedAt
          ? Math.round((now.getTime() - call.startedAt.getTime()) / 1000)
          : call.status === 'answered'
            ? (reportedDuration ?? 0)
            : 0;
      changes = { status, endedAt: now, duration: Math.min(Math.max(measured, 0), MAX_CALL_SECONDS) };
    }

    if (!call.status || !allowedFrom.includes(call.status)) {
      return conflict('This call is no longer active');
    }

    // Conditional on the state that was just read: a concurrent change wins.
    const [result] = await db
      .update(twilioCallSessions)
      .set(changes)
      .where(and(eq(twilioCallSessions.id, callId), inArray(twilioCallSessions.status, allowedFrom)));

    if (result.affectedRows === 0) return conflict('This call is no longer active');

    return NextResponse.json({ ...call, ...changes });
  } catch (error) {
    return serverError('chat/calls PATCH', error);
  }
}

// GET /api/chat/calls/[callId] - Details of a call the user is part of
export async function GET(_request: NextRequest, { params }: { params: Promise<{ callId: string }> }) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const userId = auth.user.id;

  try {
    const callId = asId((await params).callId);
    if (!callId) return notFound('Call not found');

    const call = await findCallForParty(callId, userId);
    if (!call) return notFound('Call not found');

    const isCaller = call.callerId === userId;
    const peerId = isCaller ? call.receiverId : call.callerId;

    const [conversationRows, peerRows] = await Promise.all([
      db
        .select({ orderId: chatConversations.orderId, driverId: chatConversations.driverId })
        .from(chatConversations)
        .where(eq(chatConversations.id, call.conversationId))
        .limit(1),
      db.select({ name: user.name }).from(user).where(eq(user.id, peerId)).limit(1),
    ]);

    const conversation = conversationRows[0];
    // Decided by the server: a conversation without a driver side is a support chat.
    const isSupport = !!conversation && conversation.driverId === null;

    return NextResponse.json({
      ...call,
      orderId: conversation?.orderId ?? null,
      role: isCaller ? 'caller' : 'receiver',
      isSupport,
      peerName: isSupport ? 'Support Team' : peerRows[0]?.name || null,
    });
  } catch (error) {
    return serverError('chat/calls GET', error);
  }
}
