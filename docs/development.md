# Development

Commands and code style are in [AGENTS.md](../AGENTS.md), the settings of the daemon in the [README](../README.md). Rules for the frontend are in [web.md](web.md), for the hub in [omp.md](omp.md#rules-for-the-code).

## Dev daemons

- `just dev` runs `cmd/devhost`: a scripted fake model and a throwaway agent directory. It needs `omp` on `PATH` and installed web dependencies (`cd web && pnpm install`). `go run ./cmd/devhost --approve` asks before every tool call; `--dir <path>` keeps the data.
- `just dev` takes a free port for devhost and one for Vite, so that several checkouts can run at once. Open the `Local:` address that Vite prints; it changes with every start.
- `just run` runs the real daemon on `127.0.0.1:7717`.
- `just dev` hands a random `PASTAI_PAIR_TOKEN` to devhost and Vite, which puts it into the page. Never do this for `just run`: whoever can load the page gets the token. To see the unpaired page, open the address in the `pair=` link that devhost logs, without its `#pair=…`: devhost serves `web/dist`.
- Daemons built without a version (`just run`, `just dev`) replace the PWA's service worker with one that caches nothing (`devWorker` in `internal/server/server.go`). To test offline use or precaching, use `just build`.
- For the Android app, use the `android` CLI for SDK, emulators and devices.

## Adding an RPC method

1. Add params/result types to `internal/protocol/protocol.go`, then `just generate`. Never edit `web/src/protocol.gen.ts`.
2. Add a `case` in `conn.serve` (`internal/server/methods.go`) using `handle(c, frame, func(p Params) (any, error) …)`; a nil result becomes `{}`.
3. Implement it on `Hub` or `Session`; wrap omp failures with `rpcError`.
4. Call it with `session.call("name", params)`, which adds the `session.` prefix and `sessionId`, or `host.request("ns.name", params)`.

A new session event also needs a case in `applyEvent`; state it carries belongs in `Snapshot` too, or it is lost on reconnect. Bump `protocol.Version` for incompatible changes.

Requests of one client run concurrently, and keep running after it disconnects (`context.WithoutCancel`). A sequence gap of the events in the browser triggers a new `subscribe`.

Binary frames carry images, and output and input of terminals: kind byte, big-endian uint32 id, data.

## Database

The SQLite schema is only `CREATE TABLE IF NOT EXISTS`; there are no migrations, so changing an existing table needs one.

## Tests

- `internal/server/server_test.go` is the end-to-end suite and also covers `hub` and `store`: real omp process, SQLite and WebSocket; only the model is fake. Without `omp` on `PATH` these tests skip silently, so check with `-v`. Start with `newHost(t, config)` and the `client` helpers.
- Fake model (`internal/fakemodel/fakemodel.go`): the prompt picks the reply, e.g. `bash: <cmd>`, `write: <path>`, `ask: <html>`, `propose: <title>`, `call: <tool> <json>`, `steps: <n>`, `slow: <n>`, `think: <text>`, `markdown`, `fail`, `limit: <seconds>` (quota used up), `busy: <seconds>`; anything else is echoed. The same prompts work in `just dev`.
- CI (`.github/workflows/ci.yml`) runs `just build`, `just check`, `just test` and the Android build on Linux, with the omp version of `OMP_VERSION`. Raise it together with the `omp-rpc` SDK in `go.mod`, and rerun the server tests.
