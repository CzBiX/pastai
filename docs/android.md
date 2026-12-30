# Android app

Capacitor packages the frontend into an APK that connects directly to hosts without HTTPS, for example `ws://192.168.1.5:7717` in the LAN. A browser cannot do this: an HTTPS page cannot connect to plaintext `ws://`, and a plaintext page has no secure context. Where HTTPS is available, the PWA is enough.

Only Android is supported for now, and only a debug APK is built.

## Structure

- The native project is in `web/android` and the configuration in `web/capacitor.config.ts`, both the default locations of Capacitor. The JS part of the plugins is imported by the frontend code, so the dependencies have to be in `web/package.json`; hence the app is not split into a package of its own.
- It is the same source as the web page. `vite build --mode android` outputs to `web/dist-android`, without a Service Worker; `web/dist` remains only for embedding into the daemon. `cap sync` then copies it into the native project and generates the Gradle list of plugins; generated files are not committed.
- `inApp` (`web/src/lib/android.ts`) is a build-time constant; the browser version contains no Capacitor code.
- The frontend ships with the APK and is not loaded from the daemon, so its version may differ from the daemon's; the protocol version check in the handshake says to upgrade the older side.

## Connection

- The origin of the page is `http://localhost`, served inside the app without going over the network. It is a secure context and yet not subject to mixed content restrictions, so the mixed content setting of the WebView need not be relaxed. If the origin changes, paired hosts are lost: do not change it.
- The app allows cleartext traffic. Traffic and device credentials are not encrypted, so this is suitable only for trusted networks.
- `targetSdk` is 36. From 37 (Android 17) on, access to the local network requires the user to grant `ACCESS_LOCAL_NETWORK`; below 37 the system grants it automatically. Implement the permission request before raising `targetSdk`.
- Device credentials are in the app's `localStorage` and excluded from system backups.
- The app does not belong to any host, so pairing requires pasting the full link.

## Differences from the browser

| Part | In the app |
|---|---|
| Back | The WebView gives Back to the app, and `CloseWatcher` does not get it. In this order: close the topmost overlay, go back one history entry, move to the background |
| Color of status bar icons | Follows the theme in the app, not only the system |
| Pasting into a terminal | The WebView refuses `clipboard.readText()`, so Capacitor's clipboard plugin is used |
| External links | Open in the system browser |
| Notifications | The WebView has no `Notification`; not implemented yet |
| Content security policy | No server sends response headers, so the build writes it into a `<meta>` of the page |

- Requires WebView 126 or later (`URL.parse`); `web/old-webview.html` is shown when it is too old.
- In the background the system may suspend the app at any time, which drops the connection; back in the foreground it recovers by its cursor, as in the browser.

## Upgrading dependencies

- Dependabot combines minor versions of `@capacitor/*` into one PR, because `core`, `android` and `cli` must be upgraded together; before merging, try connecting, Back and pasting on a phone.
- The versions of the androidx libraries are Capacitor's own defaults, updated with `@capacitor/android`, and are not written into `variables.gradle`. Libraries the app uses directly are in `app/build.gradle` and updated by Dependabot.
- Major versions of Capacitor, AGP and Gradle are upgraded by hand; Dependabot does not announce them. Use the combination of AGP and Gradle that the current version of Capacitor uses.
- Upgrading a major version: following the official guide, upgrade `@capacitor/cli` first, then run `pnpm exec cap migrate` in `web/` and check the diff: `targetSdkVersion` gets raised and has to be changed back (see "Connection"); library versions are added to `variables.gradle` again and have to be removed. Finally run `just check` and `just android`, and test on a phone.

## Later

- Notifications: once the system suspends the app, local notifications cannot be sent. Receiving them in the background takes a foreground service that holds the connection, or push.
- Pairing by scanning a code, release signing and distribution.
