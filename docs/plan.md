# pastai implementation plan

An integrated development tool for omp: a Go daemon manages omp sessions, terminals, files and git; the browser frontend supports both PC and phone.

Researched on 2026-12-28, based on omp 19.8.15, paseo `9cb4888` and tern `cdbd31c`.

## Documents

This document is the overview: scope, principles, architecture, phases. The design of each part is in:

| File | Contents |
|---|---|
| [network.md](network.md) | Pairing, listening, authentication, multiple hosts, host relay, Web Push |
| [omp.md](omp.md) | rpc-ui, Go SDK, process lifecycle, supervisor, what rpc-ui cannot do |
| [sessions.md](sessions.md) | Session identity and tabs, addresses, session list, message history, titles |
| [terminal.md](terminal.md) | Terminals, opening in the terminal UI |
| [conversation.md](conversation.md) | Side questions, subagents and background tasks, bash commands, running commands directly (`!`), input prediction, usage statistics, `ask` forms |
| [files.md](files.md) | Files, changes, refreshing, sending code |
| [android.md](android.md) | Android app: structure, differences from the browser, build |
| [ui.md](ui.md) | PC and phone layout, model selection, interface language |
| [tech.md](tech.md) | Choice of dependencies, virtual list |
| [web.md](web.md) | Rules for the frontend code |
| [development.md](development.md) | Dev daemons, adding RPC methods, database, tests |

## Scope

- Platforms: the daemon supports Linux and macOS; Windows is left for later.
- Only omp is considered for now; no multi-agent abstraction.
- On phones the PWA is the main client. Android also has a Capacitor app, for connecting to hosts without HTTPS, see [android.md](android.md). There will be no iOS app.
- The daemon serves the same HTTP and WebSocket on one or more `host:port`, see [Listening](network.md#listening). Every device has to pair, the local machine included.
- Prerequisite: browsers that access the daemon remotely already do so over HTTPS (except for the Android app). Certificates and the reverse proxy are provided by the user; the daemon does not handle TLS. The local machine can use `http://localhost:<port>` directly.
- Multiple hosts and Web Push are supported, implemented in phases.

Not in scope:

- A public relay service, NAT traversal, tunnels, built-in TLS. The user's own hosts can forward to each other, see [Host relay](network.md#host-relay).
- Storing session history.
- Taking over sessions that another omp process is running.

## Guiding principles

- **UI design and architecture follow paseo**: layout, component conventions, interaction, terminology, and how it layers daemon and frontend, synchronizes and keeps the protocol compatible.
- **Features stay as close to omp as possible**: commands, approvals, `ask`, plans, goal, queueing, subagents, model selection and so on keep omp's semantics, names and defaults. What omp can already do is called directly, not built a second time.
- Where the two conflict, omp decides feature behavior. Parts of paseo that do not fit the scope are not copied, such as the multi-agent abstraction, the public relay and storing its own session history.

## Architecture

```mermaid
flowchart LR
  UI[Solid 2 PWA] <-->|HTTPS + WebSocket| D[Go daemon]
  D <-->|rpc-ui JSONL| V[supervisor]
  V <--> O[omp, one process per session]
  V <--> P[PTY terminals]
  D --> G[git / files]
  D --> S[(SQLite: devices and configuration)]
  O --> J[(omp session JSONL)]
  D -->|read-only: list and history| J
```

- **Session history**: pastai neither stores it nor builds a persistent index. The Go daemon provides both the session list and the message history by reading omp's session files, read-only; see [Session list](sessions.md#session-list) and [Message history](sessions.md#message-history).
- **SQLite**: holds only paired devices, push subscriptions, projects and workspaces, and the read and archived state of sessions (keyed by `sessionId`).
- **Workspace**: one directory is one workspace. Sessions are assigned by the `cwd` in the file header, so sessions created in the TUI show up too.
- **Synchronization**: see "Synchronization and recovery after a disconnect".
- **Protocol**: TypeScript types are generated from the Go types. Control messages are JSON, terminal data uses binary frames.
- **Distribution**: a single binary with the static files of the frontend embedded. Starting at boot uses a launchd / systemd user service.

### Synchronization and recovery after a disconnect

- The daemon keeps a live snapshot of every running session: the message being streamed, approvals and `ask` waiting for an answer, queued messages, todo, run state. After a disconnect, the event buffer alone cannot bring these back.
- Events are numbered `{epoch, seq}`, and only the most recent ones are kept, in memory. A client reconnects with its cursor and gets the missed events if they are still available; if not, or if the daemon was restarted, it gets history and a snapshot first and then the events that follow. The snapshot carries `seq`, so there is no gap between it and the following events.
- When several devices answer the same request at once, the first one counts and the others are told that it was already handled. When omp withdraws a request, it closes on all devices.

## Phases

Progress (2026-12-29): phase 1 and phase 2 (except worktrees) are complete, and were verified in desktop Chromium at PC and phone sizes. Of phase 3, the host list, direct connections and the combined session overview across hosts are complete. Not yet tested on real iOS / Android devices. Split panes currently only go side by side.

Develop the frontend with `just dev`: it starts a daemon with a scripted fake model, and Vite. It needs no model service and does not touch the omp sessions of the machine. Every start generates a random pairing token, which Vite writes into the page, so that opening it pairs automatically; `just run` works with real data and does not do this.

1. **Main path**: daemon, listening on ports, pairing and device management, session list and history, creating and resuming sessions, session titles, streamed conversation, approvals, `ask` and plan confirmation, todo, queued messages, model and thinking level, context usage, `/` commands, recovery after a disconnect, PC and phone layout, installable PWA.
2. **Development tools**: terminals, "Open in terminal UI", files, git diff, sending selected code to the agent; worktrees are postponed. Terminals are held by the supervisor and survive a daemon restart.
3. **Notifications and multiple hosts**: Web Push first, then the host list, direct connections, host relay, and session overview and push across hosts.
4. **Deeper omp features**: goal, overview of the branch tree (switching branches at a message is complete).

Acceptance of phase 1:

- Locking and unlocking the phone loses no messages.
- After the daemon restarts or crashes, paired devices need not pair again; running sessions are not interrupted and requests waiting for an answer are still there.
- After a full stop and a new start, history is complete, and interrupted sessions show "Interrupted" and can be continued.
- Viewing past sessions does not start an omp process; sessions that were compacted still show the messages from before the compaction.
- After disconnecting and reconnecting while an approval is waiting, the request is still there; when two devices answer at once, only one answer takes effect.
- When the original model of a session is unavailable, the session can go on with another model.
- Devices that are not paired or were revoked, including the browser of the local machine, cannot access any session, file or terminal.
- Approvals and `ask` can be completed on both PC and phone.

Acceptance of phase 2:

- A session can switch to the TUI and back to the web page with all messages intact and the same session ID.
- After a daemon restart, the programs in the terminals are still running.
- When the agent changes files, the list of changes and the open files update automatically; unsaved edits are not overwritten, the user chooses.
- On PC and phone alike one can browse, edit, view diffs, and put selected code into the composer of a session.

Acceptance of phase 3:

- With the phone locked, approval requests of any host are delivered by push, and tapping one opens its session.
- One host being offline does not affect the use of other directly connected hosts.
- From an HTTPS page, using host B, which has only a `ws://` address, through host A: pairing, conversation and terminals all work.

## Licenses

- paseo is Apache-2.0, tern is MIT. Keep the copyright and license notices when porting code.
- The names and icons of both are not used.
