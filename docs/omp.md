# omp integration

Each active session has one `omp --mode rpc-ui` process, driven through the official Go SDK `github.com/can1357/oh-my-pi/sdk/go/omp-rpc`.

## Why rpc-ui

Measured with the Go SDK against the local omp and a local fake model:

| | `rpc` | `rpc-ui` |
|---|---|---|
| The model can use the `ask` tool | No | Yes |
| `ask` form is requested, answered, and the model gets the result | Not applicable | Passed |
| Incremental stream with `messageUpdates: "delta"` | Passed | Passed |

## Using the SDK

- `LaunchOptions` hardcodes `--mode rpc`, so it is not used. Build the `exec.Cmd` ourselves and pass it to `omprpc.Start()`.
- `SetEventFilterCommand` has no `messageUpdates` field (omp's wire schema marks it `clientOmit`); send the raw `set_event_filter` with `client.Call()`.
- `ModelInfo` of the SDK drops the catalog's `int` (intelligence) score, so `get_available_models` stays a raw call; its output supplies the facts the picker rows lack.
- The generated `Prompt` declares no deadline and would use the SDK's 30 seconds. A prompt can wait on a model (for example `/compact`), so the hub's transport gives `prompt` the long call bound.
- The buffer of `Frames()` is unbounded, so it must be read continuously.
- Frames that are unknown or fail to decode arrive as `UnknownNotification`; they are logged and do not interrupt the session.
- The SDK has only pseudo-versions; it is pinned in `go.mod` and verified together with omp upgrades.

## Process lifecycle

- Measured: ready in about 0.55 seconds; an idle process takes about 364 MB of memory, so it must be reclaimed.
- The process is stopped 10 idle minutes after `session_settled`; the next message resumes the session.
- `prompt_result` only means that the turn ended; background tasks may still wake the agent, so it is no basis for reclaiming the process.
- Before starting a process, `omp session lease` checks whether the session is taken. When another omp is using it, the session is shown as in use elsewhere: history can still be viewed, but no messages can be sent.
- A process is started only when needed, for example to send a message, change the model or show a new session. Viewing history does not start one.
- **Resuming a session**: start omp first, then open the session with `switch_session`, not `--resume`. Measured: when the original model of the session is unavailable, `--resume` exits right away; `switch_session` only returns an error, and retrying with `provider` and `modelId` after the user chose a model opens it.
- **Environment**: launchd / systemd do not load the user's shell configuration. Before starting omp and terminals, the daemon resolves the environment of the login shell; otherwise `PATH` and API keys might be missing. It asks an interactive login shell first, then a non-interactive one, because shell files often replace an interactive shell with tmux or byobu, which fail without a terminal. If neither works, it uses its own environment.
- **Daemon restart or crash**: the omp processes keep running, see "supervisor".
- **Full stop** (`pastai daemon stop`, or the supervisor exits): the omp processes exit with it and running tasks are interrupted. When opened again, the session shows "Interrupted" and the user clicks "Continue", which is `resume` in the RPC. It does not continue by itself. Tested successfully with the fake model.

## supervisor

Modeled on paseo: the supervisor is the parent process, and the daemon is a child it can replace at any time. The supervisor of paseo keeps only terminals across restarts; here it keeps the omp processes too, because interrupting an agent costs more.

- `pastai serve` starts the supervisor, which then starts the daemon, omp and the terminals. It holds the stdin and stdout of omp and the PTYs of the terminals, exchanges data with the daemon over inherited pipes, and does not listen on any network port.
- The supervisor does not parse the omp protocol, it only forwards bytes, so upgrading pastai usually does not require replacing it. When the two are incompatible, the new daemon refuses to start and says to stop and start again. Adding terminals raised the link protocol from version 1 to 2, so after upgrading from an earlier version, run `pastai daemon stop` and `pastai daemon start` once; running sessions are interrupted.
- **Takeover**: for about every 64 KB of output it processes, the daemon hands the supervisor the state that exists only in memory (the message being streamed, running tools, requests waiting for an answer, `/btw` and so on), together with the output position it belongs to; it also does so after a request was answered and before a normal exit. The supervisor keeps the output after that position. A new daemon loads the state and then processes the kept output, so a deliberate restart and a crash take the same path.
- The position comes from marker frames that the daemon inserts between the frames of omp, because the SDK does not provide byte positions.
- Request IDs get a new prefix on every start, so that a response meant for the old daemon is not mistaken for one of its own.
- omp processes that have not opened a session yet (still starting, or waiting for another model because the original one is unavailable) are not taken over but stopped.
- After a crash the daemon is restarted automatically, at intervals that double from 1 second up to 30 seconds; if the very first start fails, everything exits. When a new version fails to start, the omp processes are still kept and it keeps retrying.
- The management commands are `pastai daemon start|restart|stop|status`, which work through `supervisor.sock` in the data directory. `restart` keeps the original command line options, reads `config.json` again, and runs the binary that is now at the same path. When nothing is running, it does the same as `start` without options; with `--if-running`, which `just restart` uses, it does nothing and succeeds, like `systemctl try-restart`.
- A running omp is not upgraded by `restart`; it uses the new version only when started again after being reclaimed while idle.

## What rpc-ui cannot do

- `/clear`, `/fork`, `/new` and `/delete` are not commands in RPC and would be sent to the model as ordinary messages. The daemon intercepts them and uses `clear_context`, `fork` and creating a session instead; `/new` does not start omp for the current session. `/delete` first interrupts the current turn, then omp runs `/session delete`: it asks for no confirmation, omp deletes the session file, the process moves to a new session, and the original tab closes; only when it is the only tab is it replaced by the new session. "Delete" in the session menu asks for confirmation first and deletes the same way, but does not go on with a new session: the tab closes and the process stops. For `/btw` see [Side questions](conversation.md#side-questions-btw). Commands that exist only in the TUI are refused by the daemon, and the page suggests opening the terminal UI.
- `/close` is pastai's own command: it closes the tab of the current session and keeps the session. While the agent works or waits for an answer it is refused with a message, to avoid closing by mistake; the close button of the tab has no such restriction. The page runs it directly, so it also works while disconnected, judging by the last known state. The daemon includes it in completion; an old page that does not know it yet sends it to the daemon, which refuses it and says to reload, and does not pass it to the model.
- The agent's bash does not use a PTY.
- There is no MCP login dialog, and login input of secrets is not supported either.
- Custom TUI components of extensions are not supported.
- There is no `/schedule`, and tasks already scheduled do not fire.
- There are no `/vibe`, `/precise`, `/tan`, `/cleanse`, `/omfg`, `/pause`, `/secrets`, `/skills`, `/settings`, `/setup`, `/extensions`, `/agents` and other commands that are implemented only in the TUI.
- A goal does not continue by itself by default; `"rpc"` has to be added to `goal.continuationModes`.

Except for goal, these cases are handled by [opening in the terminal UI](terminal.md#opening-in-the-terminal-ui).

## Rules for the code

Where things are in `internal/hub`: `session.go` session state and commands; `proc.go` omp process and frames; `client.go` RPC connection that survives restarts; `restore.go` saved state; `tui.go` handing a session to omp's terminal UI and back; `agents.go`, `jobs.go`, `services.go` subagents, background tasks and named services; `shell.go` the user's `!` commands; `hub.go` list and lifecycle. In `internal/omp`: `transcript.go`, `entry.go`, `list.go` omp's JSONL format, conversion and listing. In `internal/supervisor`: `supervisor.go` daemon restarts, control socket and single-instance lock; `keeper.go` omp processes and terminals, and their unsaved output.

Concurrency:

- `proc.gate` serializes omp frames. Run commands that may change the session through `proc.switching`; it verifies where the process went before more frames are handled.
- `Session.starting` serializes starting and stopping the process.
- `Subscriber.Send` must not block.
- After changing state call `publishState` (sends only differences); after changing list data call `hub.touch`.

Sessions and processes:

- `Session.ensure` starts a process only when an action needs it, or when a new session is shown. While `Session.terminal` is set, the session belongs to omp's terminal UI, and `ensure`/`start` refuse it: whatever would start a process or change the session must go through them.
- When omp changes the id, the process follows the new session and the old one publishes `moved`.
- State of a session that omp cannot be asked for (streamed message, running tools, open requests) belongs in `saved` (`restore.go`), or it is lost on a restart. When such state changes outside of a frame, call `client.mark()`.
- Keep the supervisor small and unaware of the omp protocol, because it outlives upgrades of the daemon. Raise `linkVersion` when old and new cannot work together.

The omp extension (`internal/omp/extension.js`), which every omp process loads and which uses internal modules of omp:

- It predicts the next message (the result is read from the session entries), names the background work a paused run waits for, reports the generation speed and the background jobs (all sent with `setStatus`), stops a job, runs the user's `!` commands, records the current branch in the session file, and turns on `tools.intentTracing` unless the user configured it.
- Its commands run through `proc.runExtension`: when omp did not load the extension, it would send them to the model as a message.

The Go SDK reads `delayMs` of `auto_retry_start` as a whole number, but omp sends fractions for its own backoff; such a frame arrives as an unknown one, and the hub reads it itself (`internal/hub/proc.go`). Whether a retry waits for a quota is a bit of `errorId` (`usageLimitFlag`), copied from omp's source.

The helper process that parses bash commands (`internal/omp/shellview.go`) is not a session.
