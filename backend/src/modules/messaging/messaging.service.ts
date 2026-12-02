/**
 * IN-APP MESSAGING between a passenger and a driver.
 * Used by BOTH the REST routes and the WebSocket handlers, so the rules are
 * written once:
 *
 *  PRIVACY: every function first calls `getConversationForParticipant`, which
 *  only finds the conversation if YOU are the passenger or the driver in it.
 *  Otherwise → 404 (we don't even confirm it exists).
 *
 *  STATUS:  sent (row created) → delivered (deliveredAt) → read (readAt)
 */
import { prisma } from '../../lib/prisma';
import { AppError } from '../../lib/errors';
import { emitToUser, isUserOnline } from '../../realtime/emitter';
import { notify } from '../notifications/notification.service';

export const MAX_MESSAGE_LENGTH = 2000;

export async function getConversationForParticipant(conversationId: string, userId: string) {
  const conv = await prisma.conversation.findFirst({
    where: { id: conversationId, OR: [{ passengerId: userId }, { driverUserId: userId }] },
    include: {
      passenger: { select: { id: true, fullName: true, accountStatus: true } },
      driverUser: { select: { id: true, fullName: true, accountStatus: true } },
    },
  });
  if (!conv) throw AppError.notFound('Conversation');
  return conv;
}

const otherParty = (conv: { passengerId: string; driverUserId: string }, me: string) =>
  conv.passengerId === me ? conv.driverUserId : conv.passengerId;

/** Passenger opens a chat with a driver (re-uses the existing one if any). */
export async function startConversation(passengerUserId: string, driverId: string) {
  const driver = await prisma.driver.findUnique({
    where: { id: driverId },
    include: { user: { select: { id: true, accountStatus: true } } },
  });
  if (!driver || driver.user.accountStatus === 'SUSPENDED') throw AppError.notFound('Driver');
  if (driver.userId === passengerUserId) throw AppError.badRequest('You cannot message yourself');

  const conversation = await prisma.conversation.upsert({
    where: { passengerId_driverUserId: { passengerId: passengerUserId, driverUserId: driver.userId } },
    create: { passengerId: passengerUserId, driverUserId: driver.userId },
    update: {},
  });
  return conversation;
}

/** My inbox: conversations with last message and unread count. */
export async function listConversations(userId: string) {
  const convs = await prisma.conversation.findMany({
    where: { OR: [{ passengerId: userId }, { driverUserId: userId }] },
    orderBy: [{ lastMessageAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }],
    take: 100,
    include: {
      passenger: { select: { id: true, fullName: true } },
      driverUser: { select: { id: true, fullName: true, driverProfile: { select: { id: true } } } },
      messages: { orderBy: { createdAt: 'desc' }, take: 1 },
    },
  });

  // One grouped query for all unread counts (instead of one query per conversation)
  const unread = await prisma.message.groupBy({
    by: ['conversationId'],
    where: { conversationId: { in: convs.map((c) => c.id) }, senderId: { not: userId }, readAt: null },
    _count: { _all: true },
  });
  const unreadMap = new Map(unread.map((u) => [u.conversationId, u._count._all]));

  return convs.map((c) => {
    const iAmPassenger = c.passengerId === userId;
    return {
      id: c.id,
      myRole: iAmPassenger ? 'PASSENGER' : 'DRIVER',
      otherParticipant: iAmPassenger
        ? { userId: c.driverUser.id, fullName: c.driverUser.fullName, driverId: c.driverUser.driverProfile?.id ?? null }
        : { userId: c.passenger.id, fullName: c.passenger.fullName },
      lastMessage: c.messages[0] ?? null,
      unreadCount: unreadMap.get(c.id) ?? 0,
      lastMessageAt: c.lastMessageAt,
    };
  });
}

/**
 * Message history, newest first, cursor-paginated: pass `before` (a message
 * id) to load older messages. Loading = the messages reached my device, so we
 * mark the other person's messages as DELIVERED.
 */
export async function getMessages(conversationId: string, userId: string, limit = 30, before?: string) {
  const conv = await getConversationForParticipant(conversationId, userId);

  let cursorDate: Date | undefined;
  if (before) {
    const ref = await prisma.message.findFirst({ where: { id: before, conversationId } });
    if (!ref) throw AppError.badRequest('Invalid cursor');
    cursorDate = ref.createdAt;
  }

  const messages = await prisma.message.findMany({
    where: { conversationId, ...(cursorDate ? { createdAt: { lt: cursorDate } } : {}) },
    orderBy: { createdAt: 'desc' },
    take: limit,
  });

  await markDelivered(conv, userId);

  return {
    data: messages,
    meta: { nextCursor: messages.length === limit ? messages[messages.length - 1].id : null },
  };
}

export async function sendMessage(conversationId: string, senderId: string, rawBody: string) {
  const body = rawBody.trim();
  if (!body) throw AppError.badRequest('Message cannot be empty');
  if (body.length > MAX_MESSAGE_LENGTH) throw AppError.badRequest(`Message is longer than ${MAX_MESSAGE_LENGTH} characters`);

  const conv = await getConversationForParticipant(conversationId, senderId);
  const recipientId = otherParty(conv, senderId);
  const recipient = conv.passengerId === recipientId ? conv.passenger : conv.driverUser;
  if (recipient.accountStatus === 'SUSPENDED') {
    throw new AppError(403, 'RECIPIENT_UNAVAILABLE', 'This user can no longer receive messages');
  }

  const recipientOnline = await isUserOnline(recipientId);
  const now = new Date();

  // Transaction: message saved + conversation timestamp updated together.
  const message = await prisma.$transaction(async (tx) => {
    const m = await tx.message.create({
      data: { conversationId, senderId, body, deliveredAt: recipientOnline ? now : null },
    });
    await tx.conversation.update({ where: { id: conversationId }, data: { lastMessageAt: now } });
    return m;
  });

  // Real-time push to both sides (the sender may have several devices)
  emitToUser(recipientId, 'message:new', message);
  emitToUser(senderId, 'message:new', message);

  // If the recipient isn't connected, leave them a notification
  if (!recipientOnline) {
    const senderName = conv.passengerId === senderId ? conv.passenger.fullName : conv.driverUser.fullName;
    await notify({
      userId: recipientId,
      type: 'NEW_MESSAGE',
      title: `New message from ${senderName}`,
      body: body.length > 80 ? `${body.slice(0, 77)}...` : body,
      data: { conversationId, messageId: message.id },
    });
  }
  return message;
}

async function markDelivered(conv: { id: string; passengerId: string; driverUserId: string }, userId: string) {
  const now = new Date();
  const { count } = await prisma.message.updateMany({
    where: { conversationId: conv.id, senderId: { not: userId }, deliveredAt: null },
    data: { deliveredAt: now },
  });
  if (count > 0) emitToUser(otherParty(conv, userId), 'message:delivered', { conversationId: conv.id, at: now });
}

/** I opened the chat → all messages from the other person are READ. */
export async function markConversationRead(conversationId: string, userId: string) {
  const conv = await getConversationForParticipant(conversationId, userId);
  const now = new Date();
  const { count } = await prisma.message.updateMany({
    where: { conversationId, senderId: { not: userId }, readAt: null },
    data: { readAt: now },
  });
  // Messages that were read were obviously delivered too
  await prisma.message.updateMany({
    where: { conversationId, senderId: { not: userId }, deliveredAt: null },
    data: { deliveredAt: now },
  });
  if (count > 0) emitToUser(otherParty(conv, userId), 'message:read', { conversationId, readerId: userId, at: now });
  return { markedRead: count };
}
