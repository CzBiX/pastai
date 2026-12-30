# Network and pairing

The daemon is equivalent to a remote shell. Apart from static files and pairing requests, every operation requires a paired device, and the browser of the local machine is no exception. There is no password.

## Pairing

1. On every start the daemon generates a random pairing token (UUID v4, 122 random bits). The startup output has only the listening URLs, not the token. `pastai pair` prints links that can be opened directly, `https://<host>/#pair=<token>`, and the token alone. The token comes after the `#`, so it does not end up in proxy logs.
2. The new device opens a link, or the link or the token is entered by hand. A link always pairs with the address in it, whatever page it is pasted into. The token alone pairs with the host of the page, or with the known host that is paired again; this is the way when the daemon does not know its address, such as behind a reverse proxy without a public URL. Adding a host needs a link.
3. The daemon verifies it and issues a long-lived credential for this device only, which the browser stores.
4. Later connections use only the device credential; a daemon restart does not require pairing again.

Rules:

- The pairing token is only for pairing and becomes invalid when the daemon restarts. `pastai pair` shows the current token or replaces it.
- SQLite stores only the hash of a device credential. Devices can be viewed and revoked in the settings; a revoked device is disconnected at once.

## Listening

- The default is to listen on `127.0.0.1`, with a reverse proxy on the same machine forwarding to it. Change the listening address only when the proxy is on another machine or the host has to accept host relay.
- It can listen on several addresses at once, for example the local machine and the LAN IP, without opening all network interfaces with `0.0.0.0`. If listening on any of the addresses fails, the daemon does not start, so that it never silently listens on one fewer.
- The listening addresses, the public URL and the idle time are set in `config.json` in the data directory, which the user creates; pastai only reads it. Precedence: command line options, environment variables, configuration file, defaults. The daemon reads it again on every start, so changes take effect with `pastai daemon restart`, without interrupting sessions; when the file has an error, `restart` reports it and does not stop the running daemon.
- The local machine is not exempted from pairing by source IP: external requests forwarded by a reverse proxy on the same machine come from `127.0.0.1` too.
- Besides the HTTPS link, `pastai pair` prints one link per listening address; local addresses are written as `http://localhost:<port>/#pair=<token>`. They have the same origin as the URLs shown at startup, because browsers store the device credential per origin.

## Connection and authentication

- Apart from static files, everything goes through one WebSocket, including pairing and attachment uploads. This way, access across hosts needs no CORS, and a relay has only one connection to forward.
- No cookies. The WebSocket authenticates or pairs in its first message; no other message is processed before that. Access control relies on the device credential, not on `Origin`.
- All data shares one connection, so attachments, files and terminal data are sent in chunks and throttled, and approvals and conversation go first. A slow client whose send backlog exceeds the limit is disconnected on its own, and recovers by its cursor when it reconnects.

## Multiple hosts

Only direct connections are supported at present; host relay is not implemented yet.

- The frontend stores the list of hosts. Each host is paired separately and its credential stored separately. Hosts are added in the settings with a pairing link of the target host, which must contain an address this device can reach.
- **Name**: a host uses its machine name by default; another name can be set in the host settings. The name is stored in the daemon of that host, and all paired devices are updated; leaving it empty restores the machine name. The browser remembers the last name and can still show it offline, but it cannot be changed offline.
- **Removing a host**: revokes the credential of this device and closes the host's tabs; it does not end the sessions and terminals on that host. A host whose credential became invalid stays in the list and can be paired again, with its tabs unchanged.
- A host that is offline, unpaired or has an incompatible version does not affect the use of other hosts.
- The identifiers of hosts, workspaces and sessions carry `hostId` since phase 1, to avoid a refactoring later.
- Plan: each host can be set to "direct" (default) or "relay through an already added host".
- A direct connection requires the target host to have its own HTTPS address, because an HTTPS page cannot connect to plaintext `ws://`. The [Android app](android.md) does not have this restriction.
- The frontend may be newer or older than a remote daemon; the handshake exchanges the protocol version and a list of capabilities.

## Host relay

Not implemented yet.

For target hosts that have only a plaintext `ws://` address. When adding a host, the user picks an already added host A, which forwards the traffic of the target host B.

```mermaid
flowchart LR
  UI[Browser] -->|wss| A[Host A]
  A -->|ws| B[Host B]
```

1. The browser connects to the relay entry of A, authenticates with its device credential for A, then gives the address of B.
2. A connects to the listening port of B, and on success forwards the data in both directions as it is, without parsing it.
3. Within this connection the browser pairs or authenticates with B. B sees the browser as the device, not A.

- It is A that accesses the address of B, so enter one that A can reach, for example the LAN IP of B. B must listen on that address.
- Only one hop is forwarded, and only to the WebSocket entry of a pastai. A does not store the address or credential of B.
- A can see all traffic of B and its device credential, and the connection between A and B is plaintext. Choose only hosts you trust, and use this only in a trusted network. The UI must point this out.
- When A is offline, the hosts relayed through it are unreachable too, and the UI must state the reason.
- Revoking a device on A also disconnects all relayed connections of that device through A.
- Web Push is sent by B directly, not through A.

## Web Push

Push is not implemented yet. At present there are only local browser notifications, when a turn ends, fails or waits for the user (`ask`, approval, plan confirmation), and only for sessions that are open in a tab: the open page sends them, based on state changes in the session list. They are off by default and enabled in the settings; there is no notification while any page is in the foreground. Nothing arrives when the page is closed or suspended by the phone's system; that takes the push described below.

- Triggers: an approval is needed, `ask` waits for an answer, a turn ended, an error. The user can switch each on or off; nothing is pushed while the page is in the foreground.
- A push contains only the host, the session title and the kind of event, no code or conversation text. Tapping it opens the session.
- The daemon must be able to reach the push services of the browser vendors.
- iOS requires adding the page to the home screen first.
- A Service Worker registration can have only one push subscription, bound to one VAPID public key. To share it among several hosts, the frontend generates the VAPID key pair and hands it to each host after pairing. This design is not verified yet.
