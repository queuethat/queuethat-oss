import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.queuethat.staff',
  appName: 'QueueThat Staff',
  webDir: 'www',
  ios: {
    // The web app has no safe-area padding of its own, so the web view is inset instead.
    contentInset: 'always',
  },
};

export default config;
