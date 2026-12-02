/**
 * /api/v1/conversations — REST version of the chat. Real-time updates come
 * over the WebSocket (see src/realtime/socket.ts); both use the same service.
 */
import { Router } from 'express';
import { z } from 'zod';
import { authenticate, currentUser, requireRole } from '../../middleware/auth';
import { validate } from '../../middleware/validate';
import * as messaging from './messaging.service';

export const messagingRouter = Router();
messagingRouter.use(authenticate);

const idParam = z.object({ id: z.string().uuid() });

messagingRouter.post(
  '/',
  requireRole('PASSENGER'),
  validate({ body: z.object({ driverId: z.string().uuid() }) }),
  async (req, res) => {
    const conv = await messaging.startConversation(currentUser(req).id, req.body.driverId);
    res.status(201).json({ data: conv });
  },
);

messagingRouter.get('/', async (req, res) => {
  res.json({ data: await messaging.listConversations(currentUser(req).id) });
});

const historyQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(30),
  before: z.string().uuid().optional(),
});

messagingRouter.get('/:id/messages', validate({ params: idParam, query: historyQuery }), async (req, res) => {
  const { limit, before } = req.query as unknown as z.infer<typeof historyQuery>;
  res.json(await messaging.getMessages(String(req.params.id), currentUser(req).id, limit, before));
});

messagingRouter.post(
  '/:id/messages',
  validate({ params: idParam, body: z.object({ body: z.string().min(1).max(messaging.MAX_MESSAGE_LENGTH) }) }),
  async (req, res) => {
    const msg = await messaging.sendMessage(String(req.params.id), currentUser(req).id, req.body.body);
    res.status(201).json({ data: msg });
  },
);

messagingRouter.post('/:id/read', validate({ params: idParam }), async (req, res) => {
  res.json({ data: await messaging.markConversationRead(String(req.params.id), currentUser(req).id) });
});
