import type { CapacitorConfig } from "@capacitor/cli";

export default {
  appId: "com.czbix.pastai",
  appName: "Pastai",
  // Built by `vite build --mode android`; the daemon serves the one in dist.
  webDir: "dist-android",
  server: {
    // A page on https://localhost could not connect to a ws:// address. On http://localhost it can,
    // and is a secure context all the same. Changing the origin loses the paired hosts.
    androidScheme: "http",
    errorPath: "old-webview.html",
  },
  android: {
    // The first one with URL.parse, the newest API the page cannot do without.
    minWebViewVersion: 126,
  },
  plugins: { SystemBars: { initialViewportFitValueHint: "cover" } },
} satisfies CapacitorConfig;
