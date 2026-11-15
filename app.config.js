import { AndroidConfig, withGradleProperties } from 'expo/config-plugins';

const isWindows = process.platform === 'win32';

// Which CPU types to build native code for. A phone only ever uses one, so a sideloaded APK built for a
// single type is far smaller. EAS profiles set this (see eas.json); the default covers every real phone.
const ALL_ARM = ['armeabi-v7a', 'arm64-v8a'];
const buildArchs = process.env.ANDROID_ABIS ? process.env.ANDROID_ABIS.split(',').map((a) => a.trim()).filter(Boolean) : ALL_ARM;

// expo-camera bundles ML Kit's document scanner (and its barcode engine) unless this is off; the app never uses it.
const withoutDocumentScanner = (config) =>
  withGradleProperties(config, (config) => {
    config.modResults = AndroidConfig.BuildProperties.updateAndroidBuildProperty(
      config.modResults,
      'expo.camera.document-scanner-enabled',
      'false',
    );
    return config;
  });

export default ({ config }) =>
  withoutDocumentScanner({
    ...config,
    plugins: [
      ...(config.plugins ?? []),
      [
        'expo-build-properties',
        {
          android: {
            // Real Android phones are ARM; x86 builds only serve emulators and nearly double the APK size.
            buildArchs,
            enableMinifyInReleaseBuilds: true,
            enableShrinkResourcesInReleaseBuilds: true,
            ...(isWindows ? { cmakeVersion: '3.31.6' } : {}),
          },
        },
      ],
    ],
  });
