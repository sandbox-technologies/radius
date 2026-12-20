# Radius server

The desktop uses radiusd for agent execution and conversation storage.
Terminal sessions and direct remote attachment remain design goals.

Last updated 2026-12-17

## Definition

The **Radius server** is the headless process that owns agent sessions. The
desktop app, the `radius` CLI, and remote machines attach to it as clients.
It keeps running when the app restarts or updates, so quitting the UI never
kills an agent chat.

`radiusd` is the name of its binary and process.

The model follows the Rex server: sessions live in the server, and every UI is
a client that can come and go.

## Terminology

Use these words exactly. Do not call the Radius server an "app server".

| Term | Means | Does not mean |
| --- | --- | --- |
| **Radius server** | The long-lived process described in this spec. | The Electron app, a hosted backend, or any provider's server. |
| **radiusd** | The Radius server's binary and process name. | |
| **Client** | Anything attached to the Radius server: the desktop app, the CLI, a remote Mac, later a phone. | |
| **Codex app-server** | The JSON-RPC process Radius launches to talk to Codex (`radius/src/main/extensions/agent-harnesses/codex/`, `packages/chat-agents/src/codex.ts`). | The Radius server. |
| **App server / dev server** | A project's own run script, for example `next dev`. | The Radius server. |
| **Agent runtime** | Existing per-harness code in `radius/src/main/lib/agent-runtime/`. | The Radius server. "Runtime" is already overloaded here (tab runtime, browser runtime). |

## Desktop conversation service

The desktop starts the headless Node entry in
`radius/src/main/radiusd/radiusd.ts` on demand. It accepts local connections
over a private socket or named pipe. It exits after a minute without clients or pending work.

1. Provider adapters normalize events. The server writes them to the turn
   journal. New turns carry the user's message in `turn.started`. An accepted
   steer carries its message in the ordered steering notice.
2. After commit the server reads one consistent
   SQLite snapshot and reduces each observed turn once across subscribers.
   It retains the incremental processor while a turn runs and releases it
   when the turn ends. A retraction rebuilds only its affected turn.
3. Each page subscribes to its bound conversation. The initial window contains
   the latest eight turns. Scrolling expands the window. Updates identify the
   ordered turn IDs and include the changed turns. The daemon keeps queued
   commands and provider sessions alive across client disconnects.
4. A turn ID identifies an attempt. A retry can replace a turn at the same
   display index. The sequence number and status identify a revision of that
   attempt. An unchanged revision keeps the same row on the page through
   visibility changes, redelivery and reconnect.

The desktop resolves tab attachments and supplies browser control, project
settings and credentials at admission. The server dispatches to the provider,
routes steering and cancellation, and derives context from the same committed
journal at send time. The browser-use RPC endpoint lives as long as radiusd.
It dispatches browser operations to the connected desktop. Disconnecting
rejects pending browser operations and leaves the turn running. The desktop
reclaims the current leases on reconnect. Browser actions are never retried.
Clients reconnect with their known revisions. Lost command acknowledgements
are never replayed automatically. Restarting the server itself interrupts
live work and discards unsent in-memory requests. No migration is included
for older journals whose events omit user messages.

## Desktop lifetime

Electron starts a detached worker from its installation and passes the
installation and profile paths explicitly. Every connection starts with a
protocol number and build identifier. An idle server from another build
releases its listener and closes its SQLite connection so the desktop can
launch the bundled version. A compatible server with live work stays in
place. An incompatible client must reconnect once that work has drained.
The server checks for clients and pending turns before retiring.

The server records error classes and operation names in a bounded
`agent-chat.sqlite.radiusd.log` beside the database. The desktop forwards
error events through its Sentry integration while attached. The log excludes
prompt text, provider output, and exception messages.

Each provider supplies file edits as `{ path, kind, linesAdded, linesRemoved,
patch? }`. Item changes drive inline edit rows. A complete turn snapshot,
including an empty snapshot, supersedes item totals in the changes card.

## Goals

- Agent turns, harness processes, and terminal sessions survive an app
  restart or update.
- The desktop app, CLI, and remote-machine clients all talk to the Radius
  server through one protocol.
- The Radius server runs without a UI, which is the path to Linux and remote
  hosts without porting the native macOS shell.

## Sketch: CLI surface

Modeled on `rex server`. Illustrative, not decided:

```sh
radius server start      # start a persistent server
radius server status
radius server stop
radius server install    # start at login and keep running
radius server logs
radius -S <host> ...     # act on another machine's Radius server
```

## Non-goals (for now)

- Moving browser tabs, profiles, or native shell state into the Radius
  server. The browser stays in the app.
- A phone client. The Radius server should make one possible, but it is not
  part of this spec.
- Hosted or multi-user operation.

## Open questions

- Should a service manager start the server for remote or CLI-only use?
- How should the CLI and remote clients authenticate and negotiate capabilities?
- How should a terminal PTY transfer ownership across desktop updates?

## Prior art

- **Rex server**: persistent server (`rex server start`, `install` to run at
  boot); sessions live in the server; windows, the CLI, and other machines
  (`rex -S`, Tailscale) attach as clients. Closest model, including remote.
- **Codex app-server**: a long-running JSON-RPC process that owns Codex
  threads and turns; Codex's IDE extension and desktop app attach to it.
- **herdr**: `herdr-core` is a headless runtime; the TUI and desktop app are
  clients.
- **Orca**: the `orcad` headless server.
