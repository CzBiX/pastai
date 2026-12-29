# pastai

A web IDE for [omp (oh-my-pi)](https://github.com/can1357/oh-my-pi). A Go daemon runs omp sessions on your machine, and you drive them from a desktop or phone browser. It ships as a single binary with the web app embedded.

## Features

- Browse, create, resume and fork omp sessions; history is read directly from omp's own session files
- Streaming chat, attachments, queued messages and `/` commands
- Tool approvals, `ask` forms and plan confirmation in the browser
- Model selection with search and filters by provider and capability, thinking levels, todos and context usage
- Suggested next messages and word completion in the composer, following your omp settings
- Browser notifications when a session in an open tab finishes a turn or needs input while pastai is open in the background (turn on in Settings)
- Automatic recovery after a disconnect, without losing messages
- Desktop and phone layouts, installable as a PWA
- Every session has its own address, with browser back and forward between sessions
- Per-device pairing, revocable at any time

Terminal, files and git, Web Push and multi-host support are not implemented yet; see [docs/plan.md](docs/plan.md) (in Chinese).

## Usage

Runs on Linux and macOS. `omp` must be on your `PATH`.

```sh
just build              # needs the tools listed under Development
bin/pastai              # start the daemon, on 127.0.0.1:7717 by default
bin/pastai pair         # show the pairing link; --new replaces it
```

Run `bin/pastai pair` while the daemon is running and open the link it prints. Every device must be paired, including the local machine.

For remote access, bring your own HTTPS reverse proxy and set its address with `--public-url`. A paired device effectively has shell access to the machine, so keep pairing links private.

| Option | Environment variable | Default | Description |
|---|---|---|---|
| `--listen` | `PASTAI_LISTEN` | `127.0.0.1:7717` | Address to listen on |
| `--public-url` | `PASTAI_PUBLIC_URL` | | HTTPS address of the reverse proxy, used in pairing links |
| `--idle-timeout` | | `10m` | How long a session stays idle before its omp process stops |
| | `PASTAI_HOME` | `~/.pastai` | Data directory |

## Development

Requires Go 1.27.3, pnpm, [just](https://github.com/casey/just) and omp. Install the web dependencies first:

```sh
cd web && pnpm install
```

Common commands, run from the repository root:

```sh
just dev        # daemon with a fake model + Vite with hot reload, on localhost:5174
just run        # daemon with your real omp config and sessions + Vite with hot reload, on localhost:5173
just build      # generate types, build the web app, output bin/pastai
just generate   # generate TypeScript types from internal/protocol
just format     # gofmt + oxfmt
just check      # formatting, go vet, staticcheck, tsc, oxlint
just test       # all Go and web tests
```

`just dev` needs no model provider and does not touch your real omp sessions. To pair, open the URL printed by Vite with the daemon's `#pair=…` appended.

Run a single test:

```sh
go test ./internal/server -run '^TestApproval$' -v
cd web && pnpm vitest run src/lib/form.test.ts
```

The `internal/server` tests run a real omp process and are skipped if `omp` is not found.
