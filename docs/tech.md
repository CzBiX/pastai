# Technology choices

| Part | Choice | Notes |
|---|---|---|
| Framework | Solid 2.0.6, `@solidjs/vite-plugin` 3, Vite 8 | |
| Components / styling | Kobalte 2.1.2, Tailwind 4.3 | |
| Virtual list | `@tanstack/virtual-core` + our own Solid 2 adapter | See below |
| Editor / terminal | CodeMirror 6, xterm.js | Loaded on demand, not in the PWA precache |
| Monospace font | System fonts, not bundled; an installed JetBrains Mono is preferred | |
| Markdown | `marked` + DOMPurify | `solid-markdown` supports only Solid 1 |
| Icons | Tailwind plugin of Iconify: `@iconify/tailwind4` + `@iconify-json/carbon` | Written as the class `icon-[carbon--close]`; only icons in use are bundled |
| diff | Drawn ourselves | `@pierre/diffs` depends on React |
| WebSocket | `github.com/coder/websocket` | |
| PTY | `github.com/creack/pty` | |
| SQLite | `modernc.org/sqlite` | No cgo, which makes cross-compiling easy |
| PWA | `vite-plugin-pwa` 2 | |
| Android app | Capacitor 9 | See [android.md](android.md) |
| Web Push | `github.com/SherClockHolmes/webpush-go` | |

Solid 2, Kobalte dialogs and Tailwind 4 were built together and verified to work in Chromium.

## Page updates

- The Service Worker of a new build takes over by itself (`registerType: "autoUpdate"`), so any reload shows the new version. Open pages are not reloaded; they show a prompt with a Reload button that stays until it is used or closed.
- Besides the check of the browser on every page load, the page looks for a new version when the daemon it came from answers again, which covers an upgrade followed by `pastai daemon restart`.
- There is no prompt in the Android app, whose files come with it, nor without HTTPS or localhost, where browsers offer no Service Worker.

## Virtual list

| Option | Solid 2 | Chat stream support |
|---|---|---|
| `@tanstack/solid-virtual` 3.14.4 | Fails to build, depends on the removed `solid-js/store` | Yes |
| `virtua` 0.56.1 | Works | Has `shift`; sticking to the bottom has to be written ourselves |
| `virtual-core` 3.22.2 + adapter | Works | Built-in `anchorTo: "end"`, `followOnAppend` |

The adapter is about 25 lines. Measured in Chromium:

- The last row growing 60 times in a row: always stays at the bottom.
- Resting in the middle of the list while the bottom grows 20 times: visible rows move 0px.
- Inserting 100 history entries at the top: visible rows move 0px.

Official Solid 2 support is in [TanStack/virtual#1350](https://github.com/TanStack/virtual/pull/1350); it can replace the adapter once released.
