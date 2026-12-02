/**
 * /api/v1/notifications — the bell icon.
 */
import { Router } from 'express';
import { z } from 'zod';
import { authenticate, currentUser } from '../../middleware/auth';
import { validate } from '../../middleware/validate';
import { paginationQuery } from '../../lib/pagination';
import { listNotifications, markAllRead, markRead } from './notification.service';

export const notificationsRouter = Router();
notificationsRouter.use(authenticate);

const listQuery = paginationQuery.extend({
  unreadOnly: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});

notificationsRouter.get('/', validate({ query: listQuery }), async (req, res) => {
  const { unreadOnly, ...page } = req.query as unknown as z.infer<typeof listQuery>;
  res.json(await listNotifications(currentUser(req).id, page, unreadOnly));
});

notificationsRouter.patch('/:id/read', validate({ params: z.object({ id: z.string().uuid() }) }), async (req, res) => {
  await markRead(currentUser(req).id, String(req.params.id));
  res.status(204).end();
});

notificationsRouter.post('/read-all', async (req, res) => {
  res.json({ data: await markAllRead(currentUser(req).id) });
});
