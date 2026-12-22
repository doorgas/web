import { NextRequest, NextResponse } from 'next/server';
import { and, asc, desc, eq, gte, ne, or } from 'drizzle-orm';
import { v4 as uuidv4 } from 'uuid';
import { db } from '@/lib/db';
import { chatConversations, chatMessages, drivers, orders, user } from '@/lib/schema';
import { forbidden, requireUser } from '@/lib/api-auth';
import { asId, asString, badRequest, clampInt, notFound, readJsonObject, serverError } from '@/lib/api-utils';
import { rateLimit, tooManyRequests } from '@/lib/rate-limit';

const MAX_MESSAGE_LENGTH = 2000;
const HISTORY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const CLOSED_ORDER_STATUSES = ['completed', 'cancelled'];

/** The conversation, only when the user is one of its two parties. */
async function findConversationForMember(conversationId: string, userId: string) {
  const [conversation] = await db
    .select({
      id: chatConversations.id,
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

/**
 * A driver / customer conversation closes with its order; support
 * conversations (no driver side) stay open. Closed conversations stay readable.
 */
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

// GET - Messages of a conversation (oldest first).
//   ?conversationId=..&limit=..&offset=..   the newest `limit` messages
//   ?conversationId=..&afterMessageId=..    messages written after that one (polling)
export async function GET(request: NextRequest) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const userId = auth.user.id;

  try {
    const { searchParams } = request.nextUrl;
    const conversationId = asId(searchParams.get('conversationId'));
    if (!conversationId) return badRequest('Conversation ID is required');

    const limit = clampInt(searchParams.get('limit'), 50, 1, 100);
    const offset = clampInt(searchParams.get('offset'), 0, 0, 100_000);
    const afterMessageId = asId(searchParams.get('afterMessageId'));

    const [conversation, afterRows] = await Promise.all([
      findConversationForMember(conversationId, userId),
      afterMessageId
        ? db
            .select({ createdAt: chatMessages.createdAt })
            .from(chatMessages)
            .where(and(eq(chatMessages.id, afterMessageId), eq(chatMessages.conversationId, conversationId)))
            .limit(1)
        : Promise.resolve([]),
    ]);

    if (!conversation) return notFound('Conversation not found or access denied');

    // Only the last week of history is shown.
    const oneWeekAgo = new Date(Date.now() - HISTORY_WINDOW_MS);
    const afterCreatedAt = afterRows[0]?.createdAt ?? null;
    const isPolling = !!afterMessageId && !!afterCreatedAt;

    const columns = {
      id: chatMessages.id,
      conversationId: chatMessages.conversationId,
      senderId: chatMessages.senderId,
      senderKind: chatMessages.senderKind,
      message: chatMessages.message,
      messageType: chatMessages.messageType,
      isRead: chatMessages.isRead,
      createdAt: chatMessages.createdAt,
      senderName: user.name,
    };

    // created_at has a resolution of one second: "after" means the same second
    // or later, without the anchor message itself. The client drops the ids it
    // already has, so a message written in the anchor's second is not lost.
    const rawMessages = isPolling
      ? await db
          .select(columns)
          .from(chatMessages)
          .leftJoin(user, eq(user.id, chatMessages.senderId))
          .where(
            and(
              eq(chatMessages.conversationId, conversationId),
              gte(chatMessages.createdAt, oneWeekAgo),
              gte(chatMessages.createdAt, afterCreatedAt),
              ne(chatMessages.id, afterMessageId)
            )
          )
          .orderBy(asc(chatMessages.createdAt), asc(chatMessages.id))
          .limit(limit)
      : (
          await db
            .select(columns)
            .from(chatMessages)
            .leftJoin(user, eq(user.id, chatMessages.senderId))
            .where(and(eq(chatMessages.conversationId, conversationId), gte(chatMessages.createdAt, oneWeekAgo)))
            .orderBy(desc(chatMessages.createdAt), desc(chatMessages.id))
            .limit(limit)
            .offset(offset)
        ).reverse();

    const messages = rawMessages.map((msg) => ({
      ...msg,
      senderName: msg.senderKind === 'support_bot' ? 'Support Team' : msg.senderName || 'Unknown',
    }));

    return NextResponse.json({ messages });
  } catch (error) {
    return serverError('chat/messages GET', error);
  }
}

// POST - Send a text message to a conversation the user is part of.
export async function POST(request: NextRequest) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const senderId = auth.user.id;

  try {
    const limited = rateLimit(`chat-message:${senderId}`, 30, 60_000);
    if (!limited.ok) {
      return tooManyRequests(limited.retryAfterSeconds, 'You are sending messages too quickly. Please wait a moment.');
    }

    const body = await readJsonObject(request);
    const conversationId = asId(body.conversationId);
    if (!conversationId) return badRequest('Conversation ID and message are required');

    if (typeof body.message !== 'string' || !body.message.trim()) {
      return badRequest('Conversation ID and message are required');
    }
    const message = asString(body.message, MAX_MESSAGE_LENGTH);
    if (!message) return badRequest(`Messages can be at most ${MAX_MESSAGE_LENGTH} characters long`);

    const conversation = await findConversationForMember(conversationId, senderId);
    if (!conversation) return notFound('Conversation not found or access denied');

    if (await isConversationClosed(conversation)) {
      return forbidden('This conversation is closed');
    }

    // Whole seconds, so the value returned here equals the stored one.
    const now = new Date();
    now.setMilliseconds(0);

    // The sender kind and message type are decided here, never by the client.
    const newMessage = {
      id: uuidv4(),
      conversationId,
      senderId,
      senderKind: 'user',
      message,
      messageType: 'text',
      isRead: false,
      createdAt: now,
    };

    await db.insert(chatMessages).values(newMessage);
    await db
      .update(chatConversations)
      .set({ lastMessageAt: now, updatedAt: now })
      .where(eq(chatConversations.id, conversationId));

    return NextResponse.json({
      message: { ...newMessage, senderName: auth.user.name || 'Unknown' },
    });
  } catch (error) {
    return serverError('chat/messages POST', error);
  }
}
