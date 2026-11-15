import { ChatMessage, ContactRecord } from '@/types';

/** How long after a call or message a passenger keeps streaming their position to that driver. */
export const SHARE_WINDOW_MS = 2 * 60 * 60_000;

/** A pickup point newer than this counts as live on the driver's map. */
export const LIVE_FRESH_MS = 2 * 60_000;

/** Drivers this passenger called or messaged within the share window, i.e. who should get their live position. */
export function driversToShareWith(
  passengerId: string | null | undefined,
  contacts: ContactRecord[],
  messages: ChatMessage[],
  now: number = Date.now(),
): string[] {
  if (!passengerId) return [];
  const since = now - SHARE_WINDOW_MS;
  const ids = new Set<string>();
  for (const c of contacts) if (c.passengerId === passengerId && Date.parse(c.contactedAt) >= since) ids.add(c.driverId);
  for (const m of messages) if (m.passengerId === passengerId && m.sender === 'passenger' && Date.parse(m.sentAt) >= since) ids.add(m.driverId);
  return [...ids];
}

export function isLiveFix(updatedAt: string | undefined, now: number = Date.now()): boolean {
  return !!updatedAt && now - Date.parse(updatedAt) < LIVE_FRESH_MS;
}
