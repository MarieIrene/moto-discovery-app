/**
 * ENTRY POINT — `npm run dev` starts here.
 * Creates the HTTP server, attaches Socket.IO to the same port, and shuts
 * down cleanly (closes DB connections) when stopped.
 */
import http from 'node:http';
import { env } from './config/env';
import { createApp } from './app';
import { createSocketServer } from './realtime/socket';
import { prisma } from './lib/prisma';

const app = createApp();
const server = http.createServer(app);
const io = createSocketServer(server);

server.listen(env.PORT, () => {
  /* eslint-disable no-console */
  console.log(`🏍️  Moto Discovery API running on http://localhost:${env.PORT}`);
  console.log(`📚 Swagger docs:   http://localhost:${env.PORT}/docs`);
  console.log(`❤️  Health check:  http://localhost:${env.PORT}/health`);
});

async function shutdown(signal: string) {
  console.log(`\n${signal} received, shutting down...`);
  await io.close(); // also closes the HTTP server
  await prisma.$disconnect();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
