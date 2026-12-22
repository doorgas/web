import { NextRequest, NextResponse } from 'next/server';
import { and, eq, ne, or } from 'drizzle-orm';
import { db } from '@/lib/db';
import { chatConversations, chatMessages } from '@/lib/schema';
import { requireUser } from '@/lib/api-auth';
import { asId, badRequest, notFound, readJsonObject, serverError } from '@/lib/api-utils';

// PUT - Mark the other party's messages in a conversation as read.
export async function PUT(request: NextRequest) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const userId = auth.user.id;

  try {
    const body = await readJsonObject(request);
    const conversationId = asId(body.conversationId);
    if (!conversationId) return badRequest('Conversation ID is required');

    const [conversation] = await db
      .select({ id: chatConversations.id })
      .from(chatConversations)
      .where(
        and(
          eq(chatConversations.id, conversationId),
          or(eq(chatConversations.customerId, userId), eq(chatConversations.driverId, userId))
        )
      )
      .limit(1);

    if (!conversation) return notFound('Conversation not found or access denied');

    // Only rows that are still unread are touched (messages the user sent are never included).
    await db
      .update(chatMessages)
      .set({ isRead: true })
      .where(
        and(
          eq(chatMessages.conversationId, conversationId),
          eq(chatMessages.isRead, false),
          or(ne(chatMessages.senderId, userId), eq(chatMessages.senderKind, 'support_bot'))
        )
      );

    return NextResponse.json({ success: true, message: 'Messages marked as read' });
  } catch (error) {
    return serverError('chat/messages/mark-read', error);
  }
}
