# Repository Guidelines

## Project Overview

pastai is a web IDE for [omp (oh-my-pi)](https://github.com/can1357/oh-my-pi). A Go daemon runs omp sessions; a SolidJS 2 PWA drives them from desktop and phone browsers. It ships as one binary with the web app embedded.

- omp only, no multi-agent abstraction. Feature behavior, names and defaults follow omp; UI follows paseo.
- `docs/` holds the design documents: `docs/plan.md` is the overview (scope, architecture, phases) and lists the others. Read the matching one before changing behavior, and update it there. Phase 1, phase 2 without worktrees, multiple hosts with direct connections and the subagents of phase 4 are built. Worktrees, Web Push and host relay are **not implemented**, even where the plan describes them in the present tense.

## Architecture & Data Flow

```
browser ── WebSocket /ws ── server ─┬─ hub ─────── supervisor ── omp --mode rpc-ui (one process per active session)
                              │     │   └──── omp session JSONL (read-only: list, history)
                              │     ├─ terminal ── supervisor ── shell or omp's terminal UI in a PTY (one process per terminal)
                              │     └─ files, git (files on disk, git processes)
                              └──── store (SQLite; also used by hub)
```

Go dependencies: `cmd/*` → `server` → `hub` → `terminal` → `omp`, `store`, `supervisor` → `protocol`, and `server` → `files` → `git` → `protocol`. Never import upward.

`pastai serve` is the supervisor. It owns the omp processes and the terminals, and runs the daemon (server and hub) as a child, which it can replace while they go on.

- **Request**: `Host.request` / `Session.call` (web) → `ClientFrame` → `conn.serve` (`internal/server/methods.go`) → `Hub`/`Session` method → `ServerFrame` with the same id. Requests of one client run concurrently, and keep running after it disconnects (`context.WithoutCancel`).
- **Event**: omp frame → `proc.handle` → mutate `hub.Session` → `Session.publish` → `ServerFrame{event}` → `applyEvent` (`web/src/state/session-data.ts`) → store → components.
- **Resync**: each session has a cursor `{epoch, seq}` and an in-memory event ring. A client that reconnects gets the missed events, or a full snapshot. A sequence gap in the browser triggers a new `subscribe`.
- **Terminal**: output → `terminal.Terminal` ring → each connection pulls at its own position (`conn.output`), as far as the browser acknowledged what it got. One that fell behind the ring starts over with a reset. Input goes from the read loop straight to the supervisor.
- **Binary frames** carry images, and output and input of terminals: kind byte, big-endian uint32 id, data.

Invariants:

- omp owns session content. Never write its session files and never store history or titles in SQLite.
- Only one omp process may have a session at a time: a second one makes omp move the conversation to a new id. While `Session.terminal` is set, the session belongs to omp's terminal UI (`internal/hub/tui.go`): whatever would start a process or change the session must go through `Session.ensure`/`start`, which refuse it. The terminal's saved state names its session, and `Hub.New` claims these sessions before a client can connect.
- The session id is omp's own. When omp changes id (fork, branch, takeover), the process follows the new session and the old one publishes `moved`.
- A daemon restart or crash must not interrupt omp. State of a session that omp cannot be asked for (streamed message, running tools, open requests) belongs in `saved` (`internal/hub/restore.go`), or it is lost on a restart. When such state changes outside of a frame, call `client.mark()`.
- Commands of the extension run through `proc.runExtension`: when omp did not load the extension, it would send them to the model as a message.
- The supervisor outlives upgrades of the daemon: keep it small and unaware of the omp protocol, and raise `linkVersion` when old and new cannot work together.
- What the supervisor keeps of a terminal starts at the start of the ring, together with the terminal modes set before it (`internal/terminal/tracker.go`). Its limit for unsaved output must stay above the size of the ring, or the program blocks for good.
- Queries of a program in replayed output were answered before: the browser must not answer them again. Nor may it answer one that is a few seconds old: another program would read the answer. Of several clients, only the one that chose the size answers.
- `Hub.Close` closes the connection to the supervisor, so `terminal.Manager.Close` comes before it.
- Viewing history must not start an omp process; `Session.ensure` starts one only when an action needs it, or when a new session is shown: its model and settings come from omp.
- Bash commands are presented by omp's native addon through a helper process (`internal/omp/shellview.go`), which is not a session. It is an internal interface of omp: when it fails, the original command is shown.
- pastai changes a git repository only when the user stages, unstages or discards changes (`internal/git/index.go`); committing is `omp commit` in a terminal (`internal/hub/commit.go`). Discarding acts on what `git status` says at that moment, never on the kind of change the client saw. Run git only through `Git.run`: it keeps the user's configuration from changing the output, takes no locks (unless `writes` is set) and has a timeout. A new option of git that changes a format has to be pinned there or in `diffOptions`.
- A save names the revision the text is based on, and the daemon refuses it when the file has another one. The browser keeps unsaved text in `localStorage`, one entry per window (`state/unsaved.ts`).
- Every omp process loads an omp extension (`internal/omp/extension.js`), which uses internal modules of omp. It predicts the next message (the result is read from the session entries), names the background work a paused run waits for, reports the generation speed and the background jobs (all sent with `setStatus`), stops a job, runs the user's `!` commands (`internal/hub/shell.go`), records the current branch in the session file, and turns on `tools.intentTracing` unless the user configured it.
- The conversation of a subagent is a read-only `hub.Session` with the id `<session id>/<subagent id>`: it follows the subagent's file, never has a process and is not listed.
- Named services (bash with `name`) belong to omp's own daemon and to the project directory, not to a session. The hub reads them over one connection to that daemon, never through the extension, so that they show without an omp process. The protocol is internal to omp. An open connection keeps omp's daemon from exiting: hold it only while a client watches a session, and never start the daemon.
- Existing sessions open with `switch_session`, not `--resume`, which exits when the session's model is gone. The terminal UI has only `--resume`.
- The first WebSocket frame must be `auth` or `pair`. No exemption for localhost, no cookies. SQLite holds only credential hashes.

## Key Directories

| Path | Purpose |
|---|---|
| `cmd/pastai` | Daemon and CLI: `serve` (also when only options are given), `daemon start`/`restart`/`stop`/`status`, `pair [--new]`, `version` |
| `cmd/devhost` | Dev daemon: fake model, throwaway agent directory |
| `internal/protocol` | Wire types; source of the TypeScript types |
| `internal/server` | HTTP, WebSocket, auth, uploads, method dispatch |
| `internal/hub` | omp processes, live session state, session list |
| `internal/terminal` | Terminals: scrollback, viewers, state across daemon restarts |
| `internal/supervisor` | Keeps omp processes and terminals across daemon restarts; restarts the daemon |
| `internal/omp` | Reads omp files, directories, shell environment |
| `internal/files` | Lists, finds, reads and writes files |
| `internal/git` | Status and diffs, from git processes |
| `internal/store` | SQLite: devices, workspaces, open tabs, read/archive marks |
| `internal/fakemodel` | Scripted OpenAI-compatible model for tests and dev |
| `web/src/lib` | Connection, markdown, `ask` form parser, virtual list |
| `web/src/state` | Hosts, sessions, layout, outbox, toasts |
| `web/src/shell` | Page frame: sidebar, tabs, panes, phone layout, pairing |
| `web/src/session` | `transcript/`, `composer/`, `request/` (approvals, forms, plans), `work/` (subagents, background tasks, services) |
| `web/src/files` | Files and changes panel, file tabs: editor, diff, sending code to a session |
| `web/src/terminal` | xterm.js (`xterm.ts`), its tab and the phone's key bar |
| `web/src/ui` | Shared primitives: `Button`, `Menu`, `Sheet`, `Toasts` |
| `web/android` | Android app: the Gradle project of Capacitor, which `web/capacitor.config.ts` configures |

## Development Commands

```sh
just build      # generate types, install + build web, then bin/pastai
just generate   # internal/protocol → web/src/protocol.gen.ts
just format     # gofmt + oxfmt
just check      # formatting, go vet, staticcheck, tsc, oxlint
just test       # go test ./... + vitest run
just dev        # devhost on 127.0.0.1:7718 + Vite on localhost:5174; pages of the Vite URL pair by themselves
just run        # real daemon on 127.0.0.1:7717 + Vite on localhost:5173: your omp config, models and sessions
just restart    # rebuild and restart the daemon of `just run`; its sessions go on
just android    # Android app, bin/pastai.apk; `just android-install` also installs it. Use the `android` CLI for SDK, emulators and devices
```

- `just dev` needs `omp` on `PATH` and installed web dependencies (`cd web && pnpm install`). It does not touch your real omp sessions.
- `go run ./cmd/devhost --approve` asks before every tool call; `--dir <path>` keeps the data.
- `just dev` hands a random `PASTAI_PAIR_TOKEN` to devhost and Vite, which puts it into the page. Never do this for `just run`: whoever can load the page gets the token. To see the unpaired page, open port 7718, which serves `web/dist`.
- The Go binary serves whatever is in `web/dist`: rebuild the web app before judging UI through it.
- Daemons built without a version (`just run`, `just dev`) replace the PWA's service worker with one that caches nothing (`devWorker` in `internal/server/server.go`). To test offline use or precaching, use `just build`.
- Daemon settings: `--listen`/`PASTAI_LISTEN` (default `127.0.0.1:7717`, several separated by commas), `--public-url`/`PASTAI_PUBLIC_URL`, `--idle-timeout`, `PASTAI_HOME` (default `~/.pastai`). Flags come before the environment, then `config.json` in `PASTAI_HOME` (`cmd/pastai/config.go`), which every start of the daemon reads again.

## Working in a Checkout

Use a separate `ovnfs` checkout for development whenever possible; edit the main folder directly only for trivial, local changes. Try to merge the checkout back when done:

```sh
cd "$(ovnfs new --rev HEAD --name <task>)"   # tracked files at HEAD, without the main folder's uncommitted edits
# edit, run `just check` and the affected tests, commit
ovnfs land <task>                            # put the commits on the main folder's branch
ovnfs rm <task>                              # only after landing succeeded
```

- If the branch has moved, use `ovnfs land <task> --rebase`, then rerun the checks on the result.
- Never discard or commit the main folder's uncommitted edits to make a merge succeed. If a conflict cannot be resolved safely, keep the checkout and report its path.

## Code Conventions & Common Patterns

**General**

- Everything in the repository is written in English: documentation (`README.md`, `docs/`, this file), code, comments, log messages and user-facing text, including CLI output and `protocol.Error` messages. Other languages appear only as test data, such as wide characters. There is no translation layer. Dates, times and numbers use the browser's locale; relative times (`5m ago`) are English.
- Comments state intent, invariants or omp/SDK workarounds, not mechanics.
- `just format` formats Go with `gofmt` and `web/` with `oxfmt` (`web/.oxfmtrc.json`); do not align or wrap by hand. `just check` fails on unformatted code and on any `staticcheck` or `oxlint` finding (`web/oxlint.config.ts`, type-aware, with the official Solid 2 rules of `eslint-plugin-solid`). Fix the code rather than disabling a rule; where a rule is wrong, disable that line with `// oxlint-disable-next-line <rule> -- <reason>`. Functions that run their callback in an event handler or track it go into `customReactiveFunctions`.

**Adding an RPC method**

1. Add params/result types to `internal/protocol/protocol.go`, then `just generate`. Never edit `web/src/protocol.gen.ts`.
2. Add a `case` in `conn.serve` using `handle(c, frame, func(p Params) (any, error) …)`; a nil result becomes `{}`.
3. Implement it on `Hub` or `Session`; wrap omp failures with `rpcError`.
4. Call it with `session.call("name", params)`, which adds the `session.` prefix and `sessionId`, or `host.request("ns.name", params)`.

A new session event also needs a case in `applyEvent`; state it carries belongs in `Snapshot` too, or it is lost on reconnect. Bump `protocol.Version` for incompatible changes.

**Go concurrency (`internal/hub`)**

- Never hold `Session.mu` across an omp call. Do hold it while publishing, so events stay ordered.
- `proc.gate` serializes omp frames. Run commands that may change the session through `proc.switching`; it verifies where the process went before more frames are handled.
- `Session.starting` serializes starting and stopping the process.
- `Subscriber.Send` must not block.
- After changing state call `publishState` (sends only differences); after changing list data call `hub.touch`.

**Go errors and dependencies**

- Return `*protocol.Error` with an `ErrorCode` when the client should react to it; use `badRequest` for invalid input.
- Dependencies are passed through `Config` structs (`hub.Config`, `server.Config`), including the `*slog.Logger`. No globals.
- The SQLite schema is only `CREATE TABLE IF NOT EXISTS`; there are no migrations, so changing an existing table needs one.

**Web: this is Solid 2, not Solid 1**

- `createStore`, `snapshot`, `omit`, `flush` come from `solid-js`; `render` and the `JSX` types from `@solidjs/web`.
- `createEffect(source, effect)` takes two functions: only the first tracks, and the second may return a cleanup. Use `onSettled(() => cleanup)` for mount/unmount; the code does not use `onCleanup` or `onMount`.
- Change stores by mutating a draft: `setStore(draft => void (draft.x = 1))`.
- A signal or store shows a write only after the next flush. Logic that must read its own write keeps a plain field (see `Session` in `web/src/state/host.ts`).
- `<For keyed={item => item.id}>` and `keyed={false}` pass the item as an accessor: `item()`.
- `class` accepts arrays and objects. Read `props.x`; do not destructure props.

**Web state and UI**

- `state/app.ts` holds module-level `hosts` and `layout`; `Host` owns the connection and session list; `Session` owns transcript, draft and sending. Keep `session-data.ts` and `layout.ts` free of I/O so they stay testable.
- Close tabs with `closeTab` of `state/app.ts` only: it ends the terminal of a tab, and asks (`shell/close-form.tsx`) before unsaved text, a running program or the turn of a terminal UI is lost.
- There can be several hosts: keep `hostId` in tabs and storage keys, and take the host from the tab or session at hand. `currentHost()` (`shell/current-host.ts`) is only for what has none. What names a host does so only when `severalHosts()`.
- Wrap user actions in `attempt(promise)` to turn failures into toasts. `RequestError.code === "disconnected"` means the outcome is **unknown**: never resend automatically.
- Kept tabs are open on all devices (`docs/sessions.md`): `changeLayout` compares the layout with `Layout.shared`, what the daemon had last, and sends the difference (`state/tab-sync.ts`). Previews, panes and the shown tab stay on the device.
- A new kind of tab: a member of `Tab` in `state/layout.ts` with its case in `tabKey` and `isSound`, its fields in `protocol.OpenTab`, then a case in `losesInput`/`release` (`state/app.ts`), `tabPath`/`parsePath` (`state/route.ts`), `tabInfo`, `tabActions` and `PaneContent`.
- Data that agents change loads through `createRefresh` (`files/refresh.ts`), which follows `Host.changes`, the visibility of the page and a slow poll.
- CodeMirror is only imported by `files/editor.ts`, and xterm.js by `terminal/xterm.ts`; both are loaded with `import()`. Chunks of such packages go to `assets/lazy/`, which the service worker does not precache (`vite.config.ts`).
- Shortcuts check `hasModifier` (`files/keys.ts`), which leaves Ctrl to a focused terminal.
- Use the color tokens of `web/src/styles.css` (`bg-raised`, `text-muted`, …), which cover light and dark. Every control has a hover effect, usually `hover:bg-hover`; that color is translucent, so a button that floats over content takes an opaque one. Icons are classes: `icon-[carbon--close]`.
- Every UI change must work on phones: `isMobile()` is below 600px, `touch:` enlarges targets, `can-hover:` guards hover-only controls. `Menu` and `Sheet` already adapt; any other overlay calls `closeOnBack`, so that Android's Back closes it.
- Text cannot be selected by default (`styles.css`). Whatever shows content the user may copy takes `select-text`, or `selectable` on a `Sheet`; `role="alert"` has it already.
- Never insert model output as HTML. Markdown goes through `lib/markdown.ts` (DOMPurify allowlist, no remote images); `ask` forms are parsed to data by `lib/form.ts`, whose semantics must match omp's parser.
- The CSP forbids inline scripts, hence `web/public/theme.js`. The Android build has a copy of the daemon's CSP in `vite.config.ts`: change both.
- The Android app is the same web app, built with `vite build --mode android` (`docs/android.md`). `inApp` (`lib/android.ts`) is a build-time constant: use Capacitor only behind it, so that the build for browsers drops both. A WebView has no `Notification`, gives Back to the app (`closeOnBack` covers it), and refuses `clipboard.readText` (use `readClipboard`).

## Important Files

- `cmd/pastai/main.go`: startup, flags, pairing socket (`pastai.sock`); `daemon.go`: `serve` and `daemon` commands
- `internal/supervisor/supervisor.go`: daemon restarts, control socket (`supervisor.sock`) and single-instance lock; `keeper.go`: omp processes and terminals, and their unsaved output
- `internal/protocol/protocol.go`: the whole wire protocol
- `internal/server/methods.go`: every RPC method; `conn.go`: handshake, send queues, uploads
- `internal/hub/session.go`: session state and commands; `proc.go`: omp process and frames; `client.go`: RPC connection that survives restarts; `restore.go`: saved state; `tui.go`: handing a session to omp's terminal UI and back; `agents.go`, `jobs.go`, `services.go`: subagents, background jobs and named services; `hub.go`: list and lifecycle
- `internal/omp/transcript.go`, `entry.go`, `list.go`: omp's JSONL format, conversion and listing
- `web/src/main.tsx` → `app.tsx` → `shell/shell.tsx`: web entry
- `web/src/lib/connection.ts`, `web/src/state/host.ts`: transport and session client; `web/src/state/document.ts`: an open file with its unsaved text
- `web/vite.config.ts`: Vite, PWA, Vitest and the `/ws` proxy (`PASTAI_DAEMON`)

## Runtime/Tooling Preferences

- Go version from `go.mod` (1.27.3). Builds use `CGO_ENABLED=0`: no cgo dependencies.
- Web packages with **pnpm** only (`web/pnpm-lock.yaml`); not npm, yarn or Bun. Run it in `web/`; there is no root package.
- `omp` must be on `PATH` at runtime. The Go SDK `omp-rpc` has only pseudo-versions: upgrade it together with omp and rerun the server tests.
- The daemon supports Linux and macOS, not Windows.
- tygo runs through `go tool`; no separate install.
- Tasks live in `justfile`; `just` must be installed. `just --list` shows them.
- TypeScript is strict, with `noUnusedLocals`, `noUnusedParameters` and `verbatimModuleSyntax` (use `import type`).

## Testing & QA

```sh
go test ./internal/omp                             # file parsing; no omp needed
go test ./internal/server -run '^TestApproval$' -v # one end-to-end test
cd web && pnpm vitest run src/lib/form.test.ts     # one web test file
```

- **`internal/server/server_test.go`** is the end-to-end suite and also covers `hub` and `store`: real omp process, SQLite and WebSocket; only the model is fake. Without `omp` on `PATH` these tests **skip silently**, so check with `-v`. Start with `newHost(t, config)` and the `client` helpers.
- **Fake model** (`internal/fakemodel/fakemodel.go`): the prompt picks the reply, e.g. `bash: <cmd>`, `write: <path>`, `ask: <html>`, `propose: <title>`, `call: <tool> <json>`, `steps: <n>`, `slow: <n>`, `think: <text>`, `markdown`, `fail`; anything else is echoed. The same prompts work in `just dev`.
- **Go tests** use the standard library only. **Web tests** are flat Vitest `test(...)` calls next to the source, in happy-dom, for logic modules; there are no component tests.
- DOMPurify does not work in happy-dom: check sanitization changes in a real browser. Check UI changes there too, at desktop and phone width.
- CI (`.github/workflows/ci.yml`) runs `just build`, `just check`, `just test` and the Android build on Linux, with the omp version of `OMP_VERSION`: raise it together with the `omp-rpc` SDK. There is no coverage threshold. Run `just check` and the affected tests before finishing.
