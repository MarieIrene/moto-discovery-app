import { act, render, screen } from '@testing-library/react-native';
import React from 'react';
import { Text } from 'react-native';
import { createSeedData } from '@/data/mock';
import { driversToShareWith, isLiveFix, SHARE_WINDOW_MS } from '@/features/passenger/liveShare';
import { appDataReducer } from '@/state/appData/reducer';
import { buildGuestPassenger } from '@/state/SelfRecordSync';
import { SessionProvider, useSession } from '@/state/SessionProvider';
import { ChatMessage, ContactRecord } from '@/types';

const NOW = Date.parse('2026-11-15T12:00:00Z');
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();
const call = (driverId: string, passengerId: string, msAgo: number): ContactRecord => ({ id: `c-${driverId}-${msAgo}`, driverId, passengerId, contactedAt: iso(msAgo), method: 'call' });
const msg = (driverId: string, passengerId: string, sender: ChatMessage['sender'], msAgo: number): ChatMessage => ({ id: `m-${driverId}-${msAgo}`, driverId, passengerId, sender, body: 'hi', sentAt: iso(msAgo) });

describe('which drivers get a passenger’s live location', () => {
  it('includes drivers called or messaged within the share window, once each', () => {
    const contacts = [call('drv-1', 'me', 5 * 60_000), call('drv-1', 'me', 10 * 60_000), call('drv-2', 'other', 60_000)];
    const messages = [msg('drv-3', 'me', 'passenger', 30 * 60_000)];
    expect(driversToShareWith('me', contacts, messages, NOW).sort()).toEqual(['drv-1', 'drv-3']);
  });

  it('stops sharing once the window has passed', () => {
    expect(driversToShareWith('me', [call('drv-1', 'me', SHARE_WINDOW_MS + 1000)], [], NOW)).toEqual([]);
  });

  it('a driver messaging the passenger does not start sharing on its own', () => {
    expect(driversToShareWith('me', [], [msg('drv-4', 'me', 'driver', 60_000)], NOW)).toEqual([]);
  });

  it('shares nothing without a passenger id', () => {
    expect(driversToShareWith(null, [call('drv-1', 'me', 0)], [], NOW)).toEqual([]);
  });

  it('treats a fix as live for two minutes', () => {
    expect(isLiveFix(iso(30_000), NOW)).toBe(true);
    expect(isLiveFix(iso(3 * 60_000), NOW)).toBe(false);
    expect(isLiveFix(undefined, NOW)).toBe(false);
  });
});

describe('passenger/setLocation', () => {
  const state0 = () => {
    const s = createSeedData(new Date(NOW));
    return { ...s, passengers: [buildGuestPassenger('guest-1'), ...s.passengers] };
  };
  const at = (msAgo: number) => iso(msAgo);

  it('stores a guest’s pickup point', () => {
    const next = appDataReducer(state0(), { type: 'passenger/setLocation', passengerId: 'guest-1', location: { latitude: -1.95, longitude: 30.06 }, at: at(0) });
    expect(next.passengers[0]).toMatchObject({ isGuest: true, location: { latitude: -1.95, longitude: 30.06 } });
  });

  it('refreshes the timestamp for a passenger standing still, at most once a minute', () => {
    let s = appDataReducer(state0(), { type: 'passenger/setLocation', passengerId: 'guest-1', location: { latitude: -1.95, longitude: 30.06 }, at: at(120_000) });
    const jitter = { latitude: -1.95001, longitude: 30.06001 };
    const soon = appDataReducer(s, { type: 'passenger/setLocation', passengerId: 'guest-1', location: jitter, at: at(100_000) });
    expect(soon).toBe(s);
    s = appDataReducer(s, { type: 'passenger/setLocation', passengerId: 'guest-1', location: jitter, at: at(0) });
    expect(s.passengers[0]?.locationUpdatedAt).toBe(at(0));
    expect(s.passengers[0]?.location).toEqual({ latitude: -1.95, longitude: 30.06 });
  });
});

let api: ReturnType<typeof useSession>;
function Probe() {
  api = useSession();
  return <Text>{api.ready ? `self:${api.selfPassengerId ?? 'none'}` : 'loading'}</Text>;
}

describe('guest passenger id', () => {
  it('gives a guest a stable passenger id and drops it on leaving guest mode', async () => {
    await render(<SessionProvider><Probe /></SessionProvider>);
    expect(await screen.findByText('self:none')).toBeTruthy();
    await act(async () => api.continueAsGuest());
    const id = api.selfPassengerId;
    expect(id).toMatch(/^guest-/);
    await act(async () => api.leaveGuestMode());
    expect(api.selfPassengerId).toBeNull();
    await act(async () => api.continueAsGuest());
    expect(api.selfPassengerId).toBe(id);
  });
});
