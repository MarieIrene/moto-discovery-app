/**
 * LIVE DEMO OF REAL-TIME MESSAGING
 *
 *   npx tsx scripts/socket-demo.ts
 *
 * Logs in as Alice (passenger) and Eric (driver) from the seed data, connects
 * both over WebSocket, sends a message from Alice and shows Eric receiving it
 * instantly, then Eric reads it and Alice gets the read receipt.
 * Requires: server running (npm run dev) + seeded database (npm run db:seed).
 */
import { io, type Socket } from 'socket.io-client';

const BASE = process.env.API_URL ?? 'http://localhost:4000';

async function login(identifier: string) {
  const res = await fetch(`${BASE}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier, password: 'Password123' }),
  });
  const json = (await res.json()) as { data: { tokens: { accessToken: string }; user: { fullName: string } } };
  return { token: json.data.tokens.accessToken, name: json.data.user.fullName };
}

function connect(token: string, name: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const s = io(BASE, { auth: { token } });
    s.on('connect', () => {
      console.log(`🔌 ${name} connected (socket ${s.id})`);
      resolve(s);
    });
    s.on('connect_error', reject);
  });
}

async function main() {
  const alice = await login('+250700000001');
  const eric = await login('+250700000101');

  const aliceSocket = await connect(alice.token, alice.name);
  const ericSocket = await connect(eric.token, eric.name);

  ericSocket.on('message:new', (m: { body: string }) => console.log(`📩 Eric received in real time: "${m.body}"`));
  aliceSocket.on('message:read', () => console.log('👀 Alice got a READ receipt from Eric'));

  // Alice's conversations (the seed created one with Eric)
  const convRes = await fetch(`${BASE}/api/v1/conversations`, { headers: { Authorization: `Bearer ${alice.token}` } });
  const convs = (await convRes.json()) as { data: { id: string }[] };
  const conversationId = convs.data[0].id;

  aliceSocket.emit('message:send', { conversationId, body: `Hi Eric, pick me up please! (${new Date().toLocaleTimeString()})` }, (ack: unknown) =>
    console.log('✅ Server acknowledged Alice\'s message:', JSON.stringify(ack).slice(0, 120), '...'),
  );

  await new Promise((r) => setTimeout(r, 1000));
  ericSocket.emit('conversation:read', { conversationId }, (ack: unknown) => console.log('✅ Eric marked as read:', JSON.stringify(ack)));

  await new Promise((r) => setTimeout(r, 1000));
  aliceSocket.close();
  ericSocket.close();
}

main().catch((e) => {
  console.error('Demo failed:', e);
  process.exit(1);
});
