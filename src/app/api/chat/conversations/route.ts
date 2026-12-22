import { NextRequest, NextResponse } from 'next/server';
import { createHash } from 'crypto';
import { and, asc, count, desc, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/mysql-core';
import { v4 as uuidv4 } from 'uuid';
import { db } from '@/lib/db';
import { chatConversations, chatMessages, drivers, orders, user } from '@/lib/schema';
import { forbidden, getDriverForUser, requireUser } from '@/lib/api-auth';
import { asId, badRequest, conflict, notFound, readJsonObject, serverError } from '@/lib/api-utils';
import { isDuplicateKeyError } from '@/lib/db-errors';
import { rateLimit, tooManyRequests } from '@/lib/rate-limit';

const MAX_CONVERSATIONS = 50;
/** A finished order: no new driver / customer chat is opened for it. */
const CLOSED_ORDER_STATUSES = ['completed', 'cancelled'];
/** Delivery states of the unassigned pickup orders the driver list shows. */
const DRIVER_VISIBLE_DELIVERY_STATUSES = ['assigned', 'out_for_delivery', 'delivered', 'failed'];

const customerUser = alias(user, 'customer_user');
const driverUser = alias(user, 'driver_user');

const conversationColumns = {
  id: chatConversations.id,
  customerId: chatConversations.customerId,
  driverId: chatConversations.driverId,
  orderId: chatConversations.orderId,
  agoraChannelName: chatConversations.agoraChannelName,
  isActive: chatConversations.isActive,
  lastMessageAt: chatConversations.lastMessageAt,
  createdAt: chatConversations.createdAt,
  updatedAt: chatConversations.updatedAt,
};

/**
 * One conversation per (kind, customer, driver, order): the id is derived from
 * those values, so two simultaneous requests cannot create two rows (the
 * primary key rejects the second insert).
 */
function conversationIdFor(isSupport: boolean, customerId: string, driverId: string | null, orderId: string | null) {
  const hex = createHash('sha256')
    .update(JSON.stringify([isSupport ? 'support' : 'chat', customerId, driverId, orderId]))
    .digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

const channelNameFor = (isSupport: boolean, conversationId: string) =>
  `${isSupport ? 'support' : 'chat'}_${conversationId.replace(/-/g, '_')}`;

// GET - The signed-in user's conversations (newest activity first, at most 50).
// `?id=<conversationId>` returns just that conversation (used by the chat room).
export async function GET(request: NextRequest) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const userId = auth.user.id;

  try {
    const rawId = request.nextUrl.searchParams.get('id');
    const singleId = rawId === null ? null : asId(rawId);
    if (rawId !== null && !singleId) return badRequest('Invalid conversation id');

    const isMember = or(eq(chatConversations.customerId, userId), eq(chatConversations.driverId, userId));

    const rows = await db
      .select({
        id: chatConversations.id,
        customerId: chatConversations.customerId,
        driverId: chatConversations.driverId,
        orderId: chatConversations.orderId,
        agoraChannelName: chatConversations.agoraChannelName,
        isActive: chatConversations.isActive,
        lastMessageAt: chatConversations.lastMessageAt,
        createdAt: chatConversations.createdAt,
        customerName: customerUser.name,
        driverName: driverUser.name,
        orderNumber: orders.orderNumber,
      })
      .from(chatConversations)
      .leftJoin(customerUser, eq(customerUser.id, chatConversations.customerId))
      .leftJoin(driverUser, eq(driverUser.id, chatConversations.driverId))
      .leftJoin(orders, eq(orders.id, chatConversations.orderId))
      .where(
        singleId
          ? and(eq(chatConversations.id, singleId), isMember)
          : and(isMember, eq(chatConversations.isActive, true))
      )
      .orderBy(desc(chatConversations.lastMessageAt), desc(chatConversations.createdAt))
      .limit(singleId ? 1 : MAX_CONVERSATIONS);

    if (rows.length === 0) {
      return NextResponse.json({ conversations: [] });
    }

    const ids = rows.map((row) => row.id);

    // Newest message time per conversation; joined back to fetch that message
    // (only a 200-character preview of it: the list shows a single line).
    const latest = db
      .select({
        conversationId: chatMessages.conversationId,
        lastCreatedAt: sql<string>`max(${chatMessages.createdAt})`.as('last_created_at'),
      })
      .from(chatMessages)
      .where(inArray(chatMessages.conversationId, ids))
      .groupBy(chatMessages.conversationId)
      .as('latest');

    const [unreadRows, lastMessageRows] = await Promise.all([
      db
        .select({ conversationId: chatMessages.conversationId, unread: count(chatMessages.id) })
        .from(chatMessages)
        .where(
          and(
            inArray(chatMessages.conversationId, ids),
            eq(chatMessages.isRead, false),
            or(ne(chatMessages.senderId, userId), eq(chatMessages.senderKind, 'support_bot'))
          )
        )
        .groupBy(chatMessages.conversationId),
      db
        .select({
          id: chatMessages.id,
          conversationId: chatMessages.conversationId,
          message: sql<string>`left(${chatMessages.message}, 200)`,
          senderId: chatMessages.senderId,
          senderKind: chatMessages.senderKind,
          createdAt: chatMessages.createdAt,
        })
        .from(chatMessages)
        .innerJoin(
          latest,
          and(
            eq(chatMessages.conversationId, latest.conversationId),
            eq(chatMessages.createdAt, latest.lastCreatedAt)
          )
        ),
    ]);

    const unreadByConversation = new Map(unreadRows.map((row) => [row.conversationId, Number(row.unread) || 0]));
    const lastMessageByConversation = new Map<string, (typeof lastMessageRows)[number]>();
    for (const row of lastMessageRows) {
      // Several messages can share the newest second: keep one, deterministically.
      const current = lastMessageByConversation.get(row.conversationId);
      if (!current || row.id > current.id) lastMessageByConversation.set(row.conversationId, row);
    }

    const conversations = rows.map((row) => {
      const isSupport = row.driverId === null;
      const customerName = row.customerName || 'Unknown Customer';
      const driverName = isSupport ? 'Support Team' : row.driverName || 'Unknown Driver';
      const lastMessage = lastMessageByConversation.get(row.id);

      return {
        id: row.id,
        customerId: row.customerId,
        driverId: row.driverId,
        isSupport,
        orderId: row.orderId || null,
        agoraChannelName: row.agoraChannelName || '',
        isActive: row.isActive ?? false,
        lastMessageAt: row.lastMessageAt || row.createdAt,
        createdAt: row.createdAt,
        customerName,
        driverName,
        customerEmail: null,
        driverEmail: null,
        lastMessage: lastMessage
          ? {
              id: lastMessage.id,
              message: lastMessage.message,
              senderId: lastMessage.senderId,
              senderKind: lastMessage.senderKind,
              createdAt: lastMessage.createdAt,
              senderName:
                lastMessage.senderKind === 'support_bot'
                  ? 'Support Team'
                  : lastMessage.senderId === row.customerId
                    ? customerName
                    : driverName,
            }
          : null,
        unreadCount: unreadByConversation.get(row.id) ?? 0,
        orderNumber: row.orderNumber || null,
      };
    });

    return NextResponse.json({ conversations });
  } catch (error) {
    return serverError('chat/conversations GET', error);
  }
}

// POST - Open (or reuse) a conversation. Both parties are derived from the
// order on the server; ids sent by the client are ignored.
//   { orderId }                    customer <-> assigned driver of that order
//   { isSupport: true, orderId? }  the caller <-> the support team
export async function POST(request: NextRequest) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const userId = auth.user.id;

  try {
    const body = await readJsonObject(request);
    const isSupport = body.isSupport === true;

    let orderId: string | null = null;
    if (body.orderId !== undefined && body.orderId !== null && body.orderId !== '') {
      orderId = asId(body.orderId);
      if (!orderId) return badRequest('Invalid order id');
    }
    if (!isSupport && !orderId) {
      return badRequest('orderId is required for driver conversations');
    }

    const [order] = orderId
      ? await db
          .select({
            id: orders.id,
            userId: orders.userId,
            assignedDriverId: orders.assignedDriverId,
            orderType: orders.orderType,
            status: orders.status,
            deliveryStatus: orders.deliveryStatus,
          })
          .from(orders)
          .where(eq(orders.id, orderId))
          .limit(1)
      : [];
    if (orderId && !order) return notFound('Order not found');

    /** The order is one this driver works on (assigned, or an open pickup order in their list). */
    const isOrderOfDriver = (driverId: string) =>
      !!order &&
      (order.assignedDriverId === driverId ||
        (order.orderType === 'pickup' &&
          order.assignedDriverId === null &&
          DRIVER_VISIBLE_DELIVERY_STATUSES.includes(order.deliveryStatus ?? '')));

    let customerId: string;
    let driverUserId: string | null = null;

    if (isSupport) {
      customerId = userId;
      if (order && order.userId !== userId) {
        const driver = await getDriverForUser(userId);
        if (!driver || !isOrderOfDriver(driver.id)) return notFound('Order not found');
      }
    } else if (order.userId === userId) {
      // Customer -> the driver assigned to their own order.
      if (!order.assignedDriverId) return conflict('No driver has been assigned to this order yet');
      const [assignedDriver] = await db
        .select({ userId: drivers.userId })
        .from(drivers)
        .where(eq(drivers.id, order.assignedDriverId))
        .limit(1);
      if (!assignedDriver || assignedDriver.userId === userId) {
        return conflict('No driver has been assigned to this order yet');
      }
      customerId = userId;
      driverUserId = assignedDriver.userId;
    } else {
      // Driver -> the customer of an order they deliver.
      const driver = await getDriverForUser(userId);
      if (!driver || !order.userId || !isOrderOfDriver(driver.id)) return notFound('Order not found');
      customerId = order.userId;
      driverUserId = userId;
    }

    const [existing] = await db
      .select(conversationColumns)
      .from(chatConversations)
      .where(
        and(
          orderId ? eq(chatConversations.orderId, orderId) : isNull(chatConversations.orderId),
          eq(chatConversations.customerId, customerId),
          driverUserId ? eq(chatConversations.driverId, driverUserId) : isNull(chatConversations.driverId),
          eq(chatConversations.isActive, true)
        )
      )
      .orderBy(asc(chatConversations.createdAt), asc(chatConversations.id))
      .limit(1);

    const now = new Date();

    if (existing) {
      // Recent activity: moves the conversation to the top of both lists.
      await db
        .update(chatConversations)
        .set({ lastMessageAt: now, updatedAt: now })
        .where(eq(chatConversations.id, existing.id));

      return NextResponse.json({ conversation: { ...existing, lastMessageAt: now, updatedAt: now } });
    }

    if (!isSupport && CLOSED_ORDER_STATUSES.includes(order.status)) {
      return forbidden('This order is closed');
    }

    const limited = rateLimit(`chat-conversation:${userId}`, 20, 10 * 60_000);
    if (!limited.ok) return tooManyRequests(limited.retryAfterSeconds);

    const buildConversation = (id: string) => ({
      id,
      customerId,
      driverId: driverUserId,
      orderId,
      agoraChannelName: channelNameFor(isSupport, id),
      isActive: true,
      lastMessageAt: now,
      createdAt: now,
      updatedAt: now,
    });

    let conversation = buildConversation(conversationIdFor(isSupport, customerId, driverUserId, orderId));

    try {
      await db.insert(chatConversations).values(conversation);
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error;

      // A parallel request created it first, or an earlier one was closed.
      const [winner] = await db
        .select(conversationColumns)
        .from(chatConversations)
        .where(eq(chatConversations.id, conversation.id))
        .limit(1);
      if (winner && winner.isActive !== false) {
        return NextResponse.json({ conversation: winner });
      }

      conversation = buildConversation(uuidv4());
      await db.insert(chatConversations).values(conversation);
    }

    return NextResponse.json({ conversation });
  } catch (error) {
    return serverError('chat/conversations POST', error);
  }
}
