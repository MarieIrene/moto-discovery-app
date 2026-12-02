/**
 * A tiny bridge between normal REST code and the WebSocket server.
 * Services call `emitToUser(userId, 'event', data)` without needing to know
 * about Socket.IO. If the socket server isn't running (e.g. in tests) the call
 * silently does nothing.
 */
import type { Server } from 'socket.io';

let io: Server | null = null;

export function setSocketServer(server: Server) {
  io = server;
}

export const userRoom = (userId: string) => `user:${userId}`;

export function emitToUser(userId: string, event: string, payload: unknown) {
  io?.to(userRoom(userId)).emit(event, payload);
}

/** Is this user connected right now (on at least one device)? */
export async function isUserOnline(userId: string): Promise<boolean> {
  if (!io) return false;
  const sockets = await io.in(userRoom(userId)).fetchSockets();
  return sockets.length > 0;
}
