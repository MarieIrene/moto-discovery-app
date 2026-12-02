/**
 * REAL-TIME LAYER (WebSockets via Socket.IO).
 *
 * HTTP is "ask → answer". A WebSocket is a connection that STAYS OPEN, so the
 * server can push things the moment they happen (new message, read receipt,
 * notification) without the phone asking every few seconds.
 *
 * Connect:   io(URL, { auth: { token: '<access token>' } })
 * Rooms:     every socket joins `user:<id>`; we emit to that room, so all of
 *            a user's devices receive the event.
 *
 * Client → server events (all reply through an acknowledgement callback):
 *   message:send        { conversationId, body }
 *   conversation:read   { conversationId }
 *   typing              { conversationId }
 *   driver:location     { latitude, longitude }        (drivers only)
 *   passenger:location  { latitude, longitude }        (passengers only)
 *
 * Server → client events:
 *   message:new, message:delivered, message:read, typing, notification:new,
 *   passenger:location, passenger:location:stopped    (to drivers the passenger contacted)
 */
import type { Server as HttpServer } from 'node:http';
import { Server, type Socket } from 'socket.io';
import { z, ZodError } from 'zod';
import { verifyAccessToken } from '../lib/jwt';
import { prisma } from '../lib/prisma';
import { AppError } from '../lib/errors';
import { env } from '../config/env';
import { setSocketServer, userRoom, emitToUser } from './emitter';
import * as messaging from '../modules/messaging/messaging.service';
import { updateLocation } from '../modules/drivers/drivers.service';
import { locationSchema } from '../modules/drivers/drivers.schemas';
import { updatePassengerLocation } from '../modules/passengers/passengers.service';

interface SocketUser {
  id: string;
}

type Ack = (response: { ok: true; data?: unknown } | { ok: false; error: { code: string; message: string } }) => void;

/** Wraps a handler: validates input, re-checks the account, catches errors and replies via ack. */
function handler<T extends z.ZodTypeAny>(
  socket: Socket,
  schema: T,
  fn: (user: SocketUser, payload: z.infer<T>) => Promise<unknown>,
) {
  return async (payload: unknown, ack?: Ack) => {
    const reply: Ack = typeof ack === 'function' ? ack : () => undefined;
    try {
      const user = socket.data.user as SocketUser;
      // A user suspended while connected is cut off at the next action
      const fresh = await prisma.user.findUnique({ where: { id: user.id }, select: { accountStatus: true } });
      if (!fresh || fresh.accountStatus === 'SUSPENDED') {
        reply({ ok: false, error: { code: 'ACCOUNT_SUSPENDED', message: 'Account suspended' } });
        socket.disconnect(true);
        return;
      }
      const data = await fn(user, schema.parse(payload));
      reply({ ok: true, data });
    } catch (err) {
      if (err instanceof AppError) reply({ ok: false, error: { code: err.code, message: err.message } });
      else if (err instanceof ZodError) reply({ ok: false, error: { code: 'VALIDATION_ERROR', message: err.issues[0]?.message ?? 'Invalid payload' } });
      else {
        console.error('Socket handler error', err); // eslint-disable-line no-console
        reply({ ok: false, error: { code: 'INTERNAL_ERROR', message: 'Something went wrong' } });
      }
    }
  };
}

export function createSocketServer(httpServer: HttpServer) {
  const io = new Server(httpServer, {
    cors: { origin: env.corsOrigins === '*' ? true : env.corsOrigins },
  });

  // ---- authentication happens once, during the handshake ----
  io.use(async (socket, next) => {
    try {
      const token = (socket.handshake.auth?.token as string | undefined) ?? '';
      const { sub } = verifyAccessToken(token.replace(/^Bearer\s+/i, ''));
      const user = await prisma.user.findUnique({ where: { id: sub }, select: { id: true, accountStatus: true } });
      if (!user || user.accountStatus !== 'ACTIVE') return next(new Error('UNAUTHORIZED'));
      socket.data.user = { id: user.id } satisfies SocketUser;
      next();
    } catch {
      next(new Error('UNAUTHORIZED'));
    }
  });

  io.on('connection', (socket) => {
    const user = socket.data.user as SocketUser;
    void socket.join(userRoom(user.id));

    const conversationId = z.object({ conversationId: z.string().uuid() });

    socket.on(
      'message:send',
      handler(socket, conversationId.extend({ body: z.string().min(1).max(messaging.MAX_MESSAGE_LENGTH) }), (u, p) =>
        messaging.sendMessage(p.conversationId, u.id, p.body),
      ),
    );

    socket.on(
      'conversation:read',
      handler(socket, conversationId, (u, p) => messaging.markConversationRead(p.conversationId, u.id)),
    );

    socket.on(
      'typing',
      handler(socket, conversationId, async (u, p) => {
        const conv = await messaging.getConversationForParticipant(p.conversationId, u.id); // privacy check
        const other = conv.passengerId === u.id ? conv.driverUserId : conv.passengerId;
        emitToUser(other, 'typing', { conversationId: conv.id, userId: u.id });
        return null;
      }),
    );

    socket.on(
      'driver:location',
      handler(socket, locationSchema, (u, p) => updateLocation(u.id, p)),
    );

    socket.on(
      'passenger:location',
      handler(socket, locationSchema, (u, p) => updatePassengerLocation(u.id, p)),
    );
  });

  setSocketServer(io);
  return io;
}
