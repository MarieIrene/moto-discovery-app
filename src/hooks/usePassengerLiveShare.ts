import { useEffect, useMemo, useState } from 'react';
import { AppState } from 'react-native';
import { demoLocationFor } from '@/data/mock';
import { driversToShareWith } from '@/features/passenger/liveShare';
import { watchLocation } from '@/services/location';
import { useAppData } from '@/state/appData/AppDataProvider';
import { useSession } from '@/state/SessionProvider';
import { useSettings } from '@/state/SettingsProvider';
import { demoPoint } from './useLiveLocation';

const DEMO_TICK_MS = 4000;

/** Re-renders every minute so the share window closes on time. */
function useMinuteClock(): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** Who can currently see this passenger's live position, and whether sharing is switched on. */
export function usePassengerShareStatus() {
  const { data } = useAppData();
  const { selfPassengerId, activeRole } = useSession();
  const { settings } = useSettings();
  const now = useMinuteClock();
  const driverIds = useMemo(
    () => (activeRole === 'passenger' ? driversToShareWith(selfPassengerId, data.contacts, data.messages, now) : []),
    [selfPassengerId, activeRole, data.contacts, data.messages, now],
  );
  return { enabled: settings.shareLiveLocation, driverIds, sharing: settings.shareLiveLocation && driverIds.length > 0 };
}

/**
 * Streams the passenger's position to their pickup point while the app is open, they have sharing on,
 * and they called or messaged a driver recently. Nothing is watched otherwise, to save battery and data.
 */
export function usePassengerLiveShare() {
  const { sharing } = usePassengerShareStatus();
  const { selfPassengerId, profile } = useSession();
  const { settings } = useSettings();
  const { actions } = useAppData();
  const [foreground, setForeground] = useState(AppState.currentState !== 'background');

  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => setForeground(s === 'active'));
    return () => sub.remove();
  }, []);

  const district = profile?.district;
  useEffect(() => {
    if (!sharing || !foreground || !selfPassengerId) return;
    const push = (point: { latitude: number; longitude: number }) => actions.setPassengerLocation(selfPassengerId, point);

    if (settings.useDemoLocation) {
      // Demo location: walk a small loop around the district town so the driver's map visibly moves.
      const centre = demoLocationFor(district);
      let step = 0;
      push(demoPoint(centre, step));
      const timer = setInterval(() => push(demoPoint(centre, ++step)), DEMO_TICK_MS);
      return () => clearInterval(timer);
    }

    let stop: (() => void) | null = null;
    let cancelled = false;
    void watchLocation(push).then((unsubscribe) => {
      if (cancelled) unsubscribe?.();
      else stop = unsubscribe;
    });
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [sharing, foreground, selfPassengerId, settings.useDemoLocation, district, actions]);
}

/** Mount once inside the passenger area. */
export function PassengerLiveShare() {
  usePassengerLiveShare();
  return null;
}
