import { router } from 'expo-router';
import React, { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import {
  AppText, Avatar, Card, ConfirmDialog, Divider, ListRow, Screen, ScreenHeader, Section, SegmentedControl, SimulatedNote, SwitchRow, useToast,
} from '@/components/ui';
import { demoPlaceName } from '@/data/mock';
import { formatPhone } from '@/lib/format';
import { canUseRole, useSession } from '@/state/SessionProvider';
import { useAccountLinks } from './GuestPrompt';
import { useSettings } from '@/state/SettingsProvider';
import { spacing } from '@/theme';

const ROLE_LABEL = { passenger: 'Passenger', driver: 'Driver', both: 'Passenger and driver' } as const;

function DemoSettings({ district }: { district?: string }) {
  const { settings, updateSettings } = useSettings();
  return (
    <Section title="Demo settings">
      <SwitchRow icon="pin" title={`Use ${demoPlaceName(district)} demo location`} subtitle="Centre discovery on your district’s main town instead of your device" value={settings.useDemoLocation} onValueChange={(v) => updateSettings({ useDemoLocation: v })} />
      <Divider />
      <SwitchRow icon="map" title="Use schematic map" subtitle="Skip the map provider, e.g. without an API key" value={settings.preferFallbackMap} onValueChange={(v) => updateSettings({ preferFallbackMap: v })} />
      <Divider />
      <SwitchRow icon="bug" title="Simulate load errors" subtitle="Show the error state when drivers load" value={settings.simulateLoadErrors} onValueChange={(v) => updateSettings({ simulateLoadErrors: v })} />
      <SimulatedNote>These switches exist to demonstrate app states. They would not appear in a released app.</SimulatedNote>
    </Section>
  );
}

/** Passenger control for sending a live pickup point to drivers they recently called or messaged. */
function LiveLocationSwitch() {
  const { settings, updateSettings } = useSettings();
  return (
    <SwitchRow
      icon="radio"
      title="Share live location with drivers"
      subtitle="Only drivers you called or messaged in the last 2 hours see where you are, while the app is open"
      value={settings.shareLiveLocation}
      onValueChange={(v) => updateSettings({ shareLiveLocation: v })}
    />
  );
}

function GuestAccount() {
  const { leaveGuestMode } = useSession();
  const { createAccount, signIn } = useAccountLinks();
  return (
    <Screen scroll>
      <ScreenHeader title="Account" />
      <Card style={styles.profile}>
        <Avatar name="Guest" size={60} />
        <View style={styles.flex}>
          <AppText variant="heading">Browsing as a guest</AppText>
          <AppText color="textMuted">Find and call drivers without an account.</AppText>
        </View>
      </Card>

      <Section title="Your account" style={styles.first}>
        <ListRow icon="person-add" title="Create a free account" subtitle="Message drivers, report problems and keep your call history" onPress={createAccount} />
        <Divider />
        <ListRow icon="log-in" title="Sign in" subtitle="Already registered on this device" onPress={signIn} />
      </Section>

      <Section title="Help">
        <LiveLocationSwitch />
        <Divider />
        <ListRow icon="lock-closed" title="Privacy & location" subtitle="Permissions and data on this device" onPress={() => router.push('/privacy')} />
        <Divider />
        <ListRow icon="shield-checkmark" title="Safety" subtitle="Riding tips and how to report a driver" onPress={() => router.push('/safety')} />
      </Section>

      <DemoSettings />

      <Section>
        <ListRow
          icon="exit"
          title="Leave guest mode"
          subtitle="Back to the welcome screen"
          onPress={() => {
            leaveGuestMode();
            router.replace('/');
          }}
        />
      </Section>
    </Screen>
  );
}

/** Profile & settings, shared by passenger and driver modes. */
export function AccountScreen() {
  const { profile, activeRole, isGuest, switchRole, signOut } = useSession();
  const toast = useToast();
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  if (isGuest) return <GuestAccount />;
  if (!profile) return null;

  const canSwitch = profile.rolePreference === 'both';
  const otherRole = activeRole === 'driver' ? 'passenger' : 'driver';

  const changeMode = (role: 'passenger' | 'driver') => {
    switchRole(role);
    toast(role === 'driver' ? 'Switched to driver mode' : 'Switched to passenger mode');
    router.replace('/');
  };

  return (
    <Screen scroll>
      <ScreenHeader title="Account" />
      <Card style={styles.profile}>
        <Avatar name={profile.fullName} size={60} />
        <View style={styles.flex}>
          <AppText variant="heading">{profile.fullName}</AppText>
          <AppText color="textMuted">{formatPhone(profile.phone)}</AppText>
          <AppText variant="caption" color="textMuted">{ROLE_LABEL[profile.rolePreference]} · {profile.district}</AppText>
        </View>
      </Card>

      <Section title="Mode" style={styles.first}>
        {canSwitch ? (
          <SegmentedControl
            accessibilityLabel="App mode"
            value={activeRole === 'driver' ? 'driver' : 'passenger'}
            onChange={changeMode}
            segments={[{ value: 'passenger', label: 'Passenger', icon: 'person' }, { value: 'driver', label: 'Driver', icon: 'bicycle' }]}
          />
        ) : (
          <ListRow
            icon={otherRole === 'driver' ? 'bicycle' : 'person'}
            title={otherRole === 'driver' ? 'Start driving' : 'Ride as a passenger'}
            subtitle={otherRole === 'driver' ? 'Add your motorcycle to register as a driver.' : 'Use the same account to find drivers.'}
            onPress={() => router.push({ pathname: '/edit-profile', params: { addRole: otherRole } })}
          />
        )}
      </Section>

      <Section title="Profile">
        <ListRow icon="create" title="Edit profile" subtitle={canUseRole(profile.rolePreference, 'driver') ? 'Name, district and motorcycle' : 'Name and district'} onPress={() => router.push('/edit-profile')} />
        <Divider />
        <ListRow icon="lock-closed" title="Privacy & location" subtitle="Permissions and data on this device" onPress={() => router.push('/privacy')} />
        {activeRole === 'passenger' ? (
          <>
            <Divider />
            <LiveLocationSwitch />
          </>
        ) : null}
        <Divider />
        <ListRow icon="shield-checkmark" title="Safety" subtitle="Riding tips and how to report a driver" onPress={() => router.push('/safety')} />
      </Section>

      <DemoSettings district={profile.district} />

      <Section>
        <ListRow icon="log-out" title="Sign out" destructive onPress={() => setConfirmSignOut(true)} />
      </Section>

      <ConfirmDialog
        visible={confirmSignOut}
        title="Sign out?"
        message="Your profile stays saved on this device. Sign in again with your phone number and password to restore it."
        confirmLabel="Sign out"
        destructive
        onCancel={() => setConfirmSignOut(false)}
        onConfirm={async () => {
          setConfirmSignOut(false);
          await signOut();
          router.replace('/');
        }}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  profile: { flexDirection: 'row', alignItems: 'center', gap: spacing.lg, marginBottom: spacing.xl },
  first: { marginTop: 0 },
  flex: { flex: 1, gap: 2 },
});
