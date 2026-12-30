# Web code

Rules for the code in `web/`, besides the code style in [AGENTS.md](../AGENTS.md#code-style). Paths are relative to `web/src`; `main.tsx` → `app.tsx` → `shell/shell.tsx` is the entry. The design of the interface is in [ui.md](ui.md), the choice of dependencies in [tech.md](tech.md).

## State

- `state/app.ts` holds module-level `hosts` and `layout`; `Host` owns the connection and session list; `Session` owns transcript, draft and sending. Keep `session-data.ts` and `layout.ts` free of I/O so they stay testable.
- Close tabs with `closeTab` of `state/app.ts` only: it ends the terminal of a tab, and asks (`shell/close-form.tsx`) before unsaved text, a running program or the turn of a terminal UI is lost.
- There can be several hosts: keep `hostId` in tabs and storage keys, and take the host from the tab or session at hand. `currentHost()` (`shell/current-host.ts`) is only for what has none. What names a host does so only when `severalHosts()`.
- Kept tabs are open on all devices ([Tab synchronization](sessions.md#tab-synchronization)): `changeLayout` compares the layout with `Layout.shared`, what the daemon had last, and sends the difference (`state/tab-sync.ts`).
- A new kind of tab: a member of `Tab` in `state/layout.ts` with its case in `tabKey` and `isSound`, its fields in `protocol.OpenTab`, then a case in `losesInput`/`release` (`state/app.ts`), `tabPath`/`parsePath` (`state/route.ts`), `tabInfo`, `tabActions` and `PaneContent`.
- Data that agents change loads through `createRefresh` (`files/refresh.ts`), which follows `Host.changes`, the visibility of the page and a slow poll.
- Shortcuts check `hasModifier` (`files/keys.ts`), which leaves Ctrl to a focused terminal. List a new one in `shell/shortcut-list.tsx`.

## Security and bundling

- Never insert model output as HTML. Markdown goes through `lib/markdown.ts` (DOMPurify allowlist, no remote images); `ask` forms are parsed to data by `lib/form.ts`, whose semantics must match omp's parser.
- The CSP forbids inline scripts, hence `web/public/theme.js`. The Android build has a copy of the daemon's CSP in `web/vite.config.ts`: change both.
- CodeMirror is only imported by `files/editor.ts`, and xterm.js by `terminal/xterm.ts`; both are loaded with `import()`. Chunks of such packages go to `assets/lazy/`, which the service worker does not precache (`web/vite.config.ts`).
- Use Capacitor only behind `inApp` (`lib/android.ts`), a build-time constant, so that the build for browsers drops both. A WebView has no `Notification`, gives Back to the app (`closeOnBack` covers it), and refuses `clipboard.readText` (use `readClipboard`). See [android.md](android.md).

## Lint and tests

- `oxlint` checks the rules of `eslint-plugin-solid` (`web/oxlint.config.ts`). Functions that run their callback in an event handler or track it go into `customReactiveFunctions`.
- Tests run in happy-dom, where DOMPurify does not work: check sanitization changes in a real browser.
