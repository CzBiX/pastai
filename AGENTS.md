# Repository Guidelines

pastai is a web IDE for [omp (oh-my-pi)](https://github.com/can1357/oh-my-pi). A Go daemon runs omp sessions; a SolidJS 2 PWA drives them from desktop and phone browsers. It ships as one binary with the web app embedded.

omp only, no multi-agent abstraction. Feature behavior, names and defaults follow omp; UI follows paseo.

## Read First

Before changing a part, read its document; update it when the behavior or a rule changes. Rules that the code does not show are in the sections named "Rules for the code", and breaking them often fails silently.

| Changing | Read |
|---|---|
| Anything in `web/` | `docs/web.md` (code), `docs/ui.md` (design) |
| `internal/hub`, `internal/omp`, `internal/supervisor` | `docs/omp.md` |
| Session list, history, titles, tabs, addresses | `docs/sessions.md` |
| Terminals, omp's terminal UI | `docs/terminal.md` |
| Files, git, sending code | `docs/files.md` |
| Side questions, subagents, background tasks, services, bash cards, `!`, predictions, `ask` | `docs/conversation.md` |
| Pairing, authentication, listening, hosts | `docs/network.md` |
| Android app | `docs/android.md` |
| RPC methods, events, database, end-to-end tests, dev daemons | `docs/development.md` |
| Scope, phases, dependencies | `docs/plan.md`, `docs/tech.md` |

Worktrees, Web Push and host relay are **not implemented**, even where the documents describe them in the present tense.

## Architecture

```
browser ── WebSocket /ws ── server ─┬─ hub ─────── supervisor ── omp --mode rpc-ui (one process per active session)
                              │     │   └──── omp session JSONL (read-only: list, history)
                              │     ├─ terminal ── supervisor ── shell or omp's terminal UI in a PTY (one process per terminal)
                              │     └─ files, git (files on disk, git processes)
                              └──── store (SQLite; also used by hub)
```

- Go dependencies: `cmd/*` → `server` → `hub` → `terminal` → `omp`, `store`, `supervisor` → `protocol`, and `server` → `files` → `git` → `protocol`. Never import upward.
- `pastai serve` is the supervisor. It owns the omp processes and the terminals, and runs the daemon (server and hub) as a child, which it can replace while they go on.
- **Request**: `Host.request` / `Session.call` (web) → `conn.serve` (`internal/server/methods.go`) → `Hub`/`Session` method → `ServerFrame` with the same id.
- **Event**: omp frame → `proc.handle` (`internal/hub/proc.go`) → mutate `hub.Session` → `Session.publish` → `applyEvent` (`web/src/state/session-data.ts`) → store → components.
- `internal/protocol/protocol.go` is the whole wire protocol; `web/src/protocol.gen.ts` is generated from it.

Invariants of every change:

- omp owns session content. Never write its session files and never store history or titles in SQLite.
- Only one omp process may have a session at a time. Whatever starts a process or changes a session goes through `Session.ensure`/`start`.
- Viewing history must not start an omp process.
- A daemon restart or crash must not interrupt omp or the terminals, nor lose the state of a session.
- Every operation needs a paired device: no exemption for localhost, no cookies.
- pastai changes a git repository only when the user stages, unstages or discards changes.
- Never insert model output as HTML.

## Directories

| Path | Contents |
|---|---|
| `cmd/pastai`, `cmd/devhost` | Daemon and CLI; dev daemon with a fake model |
| `internal/protocol` | Wire types; source of the TypeScript types |
| `internal/server` | HTTP, WebSocket, auth, uploads, method dispatch; end-to-end tests |
| `internal/hub` | omp processes, live session state, session list |
| `internal/terminal`, `internal/supervisor` | Terminals; what keeps them and omp across daemon restarts |
| `internal/omp` | Reads omp files, directories, shell environment |
| `internal/files`, `internal/git`, `internal/store` | Files; status and diffs; SQLite |
| `internal/fakemodel` | Scripted model for tests and dev |
| `web/src/lib` | Connection, markdown, `ask` form parser, virtual list |
| `web/src/state` | Hosts and sessions (`host.ts`), layout, outbox, toasts, open files with their unsaved text (`document.ts`) |
| `web/src/shell` | Page frame: sidebar, tabs, panes, phone layout, pairing |
| `web/src/session` | `transcript/`, `composer/`, `request/` (approvals, forms, plans), `work/` (subagents, background tasks, services) |
| `web/src/files`, `web/src/terminal` | Files and changes panel, editor, diff; xterm.js and the phone's key bar |
| `web/src/ui` | Shared primitives: `Button`, `Menu`, `Sheet`, `Toasts` |
| `web/android` | Android app (Capacitor) |

## Commands

```sh
just generate   # internal/protocol → web/src/protocol.gen.ts
just format     # gofmt + oxfmt; do not align or wrap by hand
just check      # formatting, go vet, staticcheck, tsc, oxlint
just test       # go test ./... + vitest run
just build      # web app and bin/pastai
just dev        # fake model, throwaway data: free ports, prints its address, pairs by itself
just run        # your real omp config and sessions: localhost:5173
just restart    # rebuild and restart the daemon of `just run`; its sessions go on

go test ./internal/server -run '^TestApproval$' -v # one end-to-end test
cd web && pnpm vitest run src/lib/form.test.ts     # one web test file
```

- Run `just check` and the affected tests before finishing. Tests of `internal/server` **skip silently** without `omp` on `PATH`: check with `-v`.
- Check UI changes in a real browser, at desktop and phone width. The Go binary serves whatever is in `web/dist`: rebuild the web app before judging UI through it.
- Web packages with **pnpm** only, in `web/`. Go without cgo.

## Working in a Checkout

Use a separate `ovnfs` checkout for development whenever possible; edit the main folder directly only for trivial, local changes. Merge the checkout back when done:

```sh
cd "$(ovnfs new --rev HEAD --name <task>)"   # tracked files at HEAD, without the main folder's uncommitted edits
# edit, run `just check` and the affected tests, commit
ovnfs land <task>                            # put the commits on the main folder's branch; if it moved: --rebase, then check again
ovnfs rm <task>                              # only after landing succeeded
```

Never discard or commit the main folder's uncommitted edits to make a merge succeed. If a conflict cannot be resolved safely, keep the checkout and report its path.

## Code Style

**General**

- Everything in the repository is written in English: documentation, code, comments, log messages and user-facing text, including CLI output and errors. Other languages appear only as test data. There is no translation layer. Dates, times and numbers use the browser's locale; relative times (`5m ago`) are English.
- Comments state intent, invariants or omp/SDK workarounds, not mechanics.
- Fix the code rather than disabling a lint rule. Where a rule is wrong, disable that line: `// oxlint-disable-next-line <rule> -- <reason>`.

**Go**

- Return `*protocol.Error` with an `ErrorCode` when the client should react to it; use `badRequest` for invalid input.
- Dependencies are passed through `Config` structs (`hub.Config`, `server.Config`), including the `*slog.Logger`. No globals.
- Never hold `Session.mu` across an omp call. Do hold it while publishing, so events stay ordered.
- Tests use the standard library only.

**Web: this is Solid 2, not Solid 1**

- `createStore`, `snapshot`, `omit`, `flush` come from `solid-js`; `render` and the `JSX` types from `@solidjs/web`.
- `createEffect(source, effect)` takes two functions: only the first tracks, and the second may return a cleanup. Use `onSettled(() => cleanup)` for mount/unmount; the code does not use `onCleanup` or `onMount`.
- Change stores by mutating a draft: `setStore(draft => void (draft.x = 1))`.
- A signal or store shows a write only after the next flush. Logic that must read its own write keeps a plain field (see `Session` in `web/src/state/host.ts`).
- `<For keyed={item => item.id}>` and `keyed={false}` pass the item as an accessor: `item()`.
- `class` accepts arrays and objects. Read `props.x`; do not destructure props. Import types with `import type`.
- Tests are flat Vitest `test(...)` calls next to the source, for logic modules; there are no component tests.

**Interface**

- Every UI change must work on phones: `isMobile()` is below 600px, `touch:` enlarges targets (rows and icon buttons to 36px, text buttons and choices to 40px), `can-hover:` guards hover-only controls. `Menu` and `Sheet` already adapt; any other overlay calls `closeOnBack`, so that Android's Back closes it.
- Use the color tokens of `web/src/styles.css` (`bg-raised`, `text-muted`, …), which cover light and dark. Every control has a hover effect, usually `hover:bg-hover`; that color is translucent, so a button that floats over content takes an opaque one. On touch screens `hover:` applies while the control is pressed, so the same class is its press feedback; `can-hover:hover:` leaves a control without any. Icons are classes: `icon-[carbon--close]`.
- Text cannot be selected by default. Whatever shows content the user may copy takes `select-text`, or `selectable` on a `Sheet`; `role="alert"` has it already.
- Wrap user actions in `attempt(promise)` to turn failures into toasts. `RequestError.code === "disconnected"` means the outcome is **unknown**: never resend automatically.
