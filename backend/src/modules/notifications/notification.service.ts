/**
 * IN-APP NOTIFICATIONS.
 * Each notification is (1) saved in the database so the user can see it later
 * and (2) pushed instantly over WebSocket if the user is connected.
 */
import type { NotificationType, Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { emitToUser } from '../../realtime/emitter';
import { paginated, toSkipTake, type Pagination } from '../../lib/pagination';
import { AppError } from '../../lib/errors';

type Tx = Prisma.TransactionClient;

interface NotifyInput {
  userId: string;
  type: NotificationType;
  title: string;
  body: string;
  data?: Prisma.InputJsonValue;
}

/**
 * Pass `tx` when called inside a database transaction so the notification is
 * only saved if the whole operation succeeds.
 */
export async function notify(input: NotifyInput, tx: Tx = prisma) {
  const notification = await tx.notification.create({ data: input });
  // Push happens right away; worst case (tx rolls back) the client refetches.
  emitToUser(input.userId, 'notification:new', notification);
  return notification;
}

export async function listNotifications(userId: string, page: Pagination, unreadOnly: boolean) {
  const where: Prisma.NotificationWhereInput = { userId, ...(unreadOnly ? { readAt: null } : {}) };
  const [items, total, unread] = await prisma.$transaction([
    prisma.notification.findMany({ where, orderBy: { createdAt: 'desc' }, ...toSkipTake(page) }),
    prisma.notification.count({ where }),
    prisma.notification.count({ where: { userId, readAt: null } }),
  ]);
  const result = paginated(items, total, page);
  return { ...result, meta: { ...result.meta, unread } };
}

export async function markRead(userId: string, notificationId: string) {
  // `userId` in the WHERE clause guarantees you can only touch YOUR notifications.
  const { count } = await prisma.notification.updateMany({
    where: { id: notificationId, userId, readAt: null },
    data: { readAt: new Date() },
  });
  if (count === 0) {
    const exists = await prisma.notification.findFirst({ where: { id: notificationId, userId } });
    if (!exists) throw AppError.notFound('Notification');
  }
}

export async function markAllRead(userId: string) {
  const { count } = await prisma.notification.updateMany({
    where: { userId, readAt: null },
    data: { readAt: new Date() },
  });
  return { updated: count };
}
