# pastai

A web IDE for [omp (oh-my-pi)](https://github.com/can1357/oh-my-pi). A Go daemon runs omp sessions on your machine, and you drive them from a desktop or phone browser. It ships as a single binary with the web app embedded.

## Features

- Browse, create, resume and fork omp sessions; history is read directly from omp's own session files
- Streaming chat, attachments, queued messages and `/` commands
- Tool approvals, `ask` forms and plan confirmation in the browser
- Subagents and background tasks: what each is doing, the conversation or output so far, and a button to stop it
- Named services that omp runs for the project, with their output and a button to stop them
- Model selection with search and filters by provider and capability, thinking levels, todos and context usage
- Suggested next messages and word completion in the composer, following your omp settings
- Browse, search, view and edit the files of a session's directory, with a warning when the agent changed a file you are editing
- Git changes of the working tree, uncommitted or since the default branch, as diffs; stage, unstage or discard them by file, and commit them with `omp commit`
- Select code in a file or diff and add it to the message of a session
- Browser notifications when a session in an open tab finishes a turn or needs input while pastai is open in the background (turn on in Settings)
- Open a session in omp's own terminal UI in the browser, for what only that can do, and go back to the web page without losing anything
- Terminals in the browser, on phones with a bar of helper keys; the programs in them go on when you disconnect
- Automatic recovery after a disconnect, without losing messages
- Running sessions and terminals go on while the daemon restarts, for example into a new version
- Desktop and phone layouts, installable as a PWA; installed on a computer, it has the usual shortcuts for tabs, such as Ctrl/Cmd+W, T and N
- An Android app for hosts without HTTPS, such as those on your local network
- Every session, file and terminal has its own address, with browser back and forward between them
- Several hosts in one page: add them by their pairing links, name them, and see the sessions of all of them together
- Per-device pairing, revocable at any time

Web Push and reaching a host through another one are not implemented yet; see [docs/plan.md](docs/plan.md).

## Usage

Runs on Linux and macOS. `omp` must be on your `PATH`.

```sh
just build              # needs the tools listed under Development
bin/pastai daemon start # run in the background, on 127.0.0.1:7717 by default
bin/pastai pair         # show the pairing links and token; --new replaces the token
```

| Command | Description |
|---|---|
| `pastai` | Show the help |
| `pastai serve [options]` | Run in the foreground, for example under launchd or systemd; `serve` can be left out before options |
| `pastai daemon start [options]` | Run in the background; logs go to `daemon.log` in the data directory |
| `pastai daemon restart [--if-running]` | Restart the daemon with the same command line options, running the binary now installed at its path and reading `config.json` again. Sessions and terminals keep running. When it is not running, this is `pastai daemon start` without options; with `--if-running` it does nothing and succeeds |
| `pastai daemon stop` | Stop the daemon **and all sessions and terminals** |
| `pastai daemon status [--json]` | Show addresses, versions, process ids and the number of omp processes and terminals; fails when not running |

A small supervisor process owns the omp processes and terminals and restarts the daemon when it crashes. To upgrade, replace the binary and run `pastai daemon restart`; the supervisor itself and omp processes that are already running stay at their old version until `daemon stop` and `daemon start`. When the new daemon says that the running supervisor is of another version, those two commands are needed; they end running sessions and terminals.

Run `bin/pastai pair` while the daemon is running and open a link it prints. At an address it does not list, such as that of a reverse proxy without `publicUrl`, open the page and enter the token instead: a pasted link pairs with the address in the link. Every device must be paired, including the local machine.

For remote access, bring your own HTTPS reverse proxy and set its address as `publicUrl`. To use several computers from one page, run pastai on each and add them under Settings → Hosts. A page opened over HTTPS can only connect to hosts with an HTTPS address of their own; the Android app connects to any.

A paired device effectively has shell access to the machine, so keep pairing links and tokens private.

### Configuration

Options are read from `~/.pastai/config.json`, which you create yourself. All of them are optional:

```json
{
  "listen": ["127.0.0.1:7717", "192.168.1.5:7717"],
  "publicUrl": "https://pastai.example.com",
  "idleTimeout": "10m"
}
```

Run `pastai daemon restart` to apply changes; sessions and terminals keep running. Command line options come before environment variables, and both before the file.

| `config.json` | Option | Environment variable | Default | Description |
|---|---|---|---|---|
| `listen` | `--listen` | `PASTAI_LISTEN` | `127.0.0.1:7717` | Addresses to listen on; separated by commas outside of the file. The daemon does not start when one of them is unavailable |
| `publicUrl` | `--public-url` | `PASTAI_PUBLIC_URL` | | Address other devices use, usually HTTPS of a reverse proxy; used in pairing links |
| `idleTimeout` | `--idle-timeout` | | `10m` | How long a session stays idle before its omp process stops |
| | | `PASTAI_HOME` | `~/.pastai` | Data directory, which also holds `config.json` |

## Android app

The app holds the web app and connects to your hosts directly, also at a plain `http://` address. It needs Android 8 and Android System WebView 126 or newer. There is no download yet; build it with a JDK (21 or newer), the [Android CLI](https://developer.android.com/tools/agents/android-cli) and the Android SDK, which the CLI finds or installs:

```sh
just android          # bin/pastai.apk
just android-install  # the same, and installs it on the connected phone
```

To reach a computer on your local network, let pastai also listen on its address there, in `~/.pastai/config.json`:

```json
{ "listen": ["127.0.0.1:7717", "192.168.1.5:7717"] }
```

```sh
bin/pastai daemon restart # or start
bin/pastai pair           # paste the link with that address into the app
```

Without HTTPS, everything including the credential of the phone crosses the network unencrypted: do this only in a network you trust.

Notifications do not work in the app yet. The APK is signed with the debug key of the computer that built it; one from another computer installs only after removing the app, which forgets its hosts.

## Development

Requires Go 1.27.3, pnpm, [just](https://github.com/casey/just) and omp. Install the web dependencies first:

```sh
cd web && pnpm install
```

Common commands, run from the repository root:

```sh
just dev        # daemon with a fake model + Vite with hot reload, on a free port
just run        # daemon with your real omp config and sessions + Vite with hot reload, on localhost:5173
just restart    # rebuild the daemon of just run and restart it, keeping its sessions running
just build      # generate types, build the web app, output bin/pastai
just generate   # generate TypeScript types from internal/protocol
just format     # gofmt + oxfmt
just check      # formatting, go vet, staticcheck, tsc, oxlint
just test       # all Go and web tests
```

`just dev` needs no model provider and does not touch your real omp sessions. Open the `Local:` address that Vite prints: it pairs by itself. Every start takes free ports, so several checkouts can run side by side.

Run a single test:

```sh
go test ./internal/server -run '^TestApproval$' -v
cd web && pnpm vitest run src/lib/form.test.ts
```

The `internal/server` tests run a real omp process and are skipped if `omp` is not found.
