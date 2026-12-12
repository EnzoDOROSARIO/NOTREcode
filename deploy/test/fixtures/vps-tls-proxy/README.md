# A disposable TLS reverse proxy, for the D6 proof

`deploy/test/vps-tls-proxy.system.test.ts` boots a real `vpsLayer` (`deploy/src/vps.ts`), starts Caddy on the
`Caddyfile` next to this file in front of it, and drives the transport through that origin the way a client on another
machine would: HTTPS with `GET /health` and `POST /invoke/threads.list`, and a WebSocket for `threads.list`.

## What it proves

- **Route parity.** The same client process answers the same body over `https://localhost:<port>` as over the runtime's
  own `http://127.0.0.1:<port>`: `/health` is `200 {"status":"ok"}`, the owner's `threads.list` carries the thread the
  runtime really holds, and a synthetic bearer (`synthetic-invalid-bearer`) gets `401` — from the proxy's TLS terminator
  and from the runtime, in that order.
- **The WebSocket survives the proxy.** The client's Hello, Welcome and one `threads.list` invocation cross the proxy on
  `wss://`, with the participant taken from the token (`alice`, `human`), and a bad bearer is refused with
  `Unauthenticated` after the handshake, not before it.
- **The upgrade is what carries the WebSocket.** The fixture with `header_up -Upgrade` added (the named temporary
  mutation, `withoutUpgrade` in the test) keeps every HTTP route and fails the WebSocket with `Disconnected`.
- **Only the generated CA is trusted.** A client process given no `NODE_EXTRA_CA_CERTS` cannot reach the proxy at all
  (`HttpClientError` over HTTPS, `Disconnected` over WSS), which is what makes the trusted run evidence rather than a
  machine-wide trust store doing the work.

Nothing here installs the CA anywhere: `skip_install_trust` keeps Caddy's root out of the system store, and the client
gets it as `NODE_EXTRA_CA_CERTS` for the length of one process.

## Running it

```sh
pnpm exec vitest run --project system deploy/test/vps-tls-proxy.system.test.ts
```

Caddy comes from `PATH` when it is there, else from Nix (`nix build nixpkgs#caddy --no-link --print-out-paths`) — the
same two-step `deploy/test/windows-install.test.ts` takes to PowerShell. A machine with neither cannot run this proof,
and the file says so in its skip reason rather than passing quietly. Ports: the runtime binds `0` and Caddy binds `0`, so
the proxy's port comes from the `actual_address` line Caddy logs; readiness is the `certificate obtained successfully`
line. No step sleeps, and no fixed port can collide with another run.

## Recorded run

Linux 6.18.65 (x86_64, 12 cores), Node v24.21.0, Caddy v2.11.9 from Nix, 2026-11-30:

```
✓ HTTP answers the same over TLS as directly: /health, the owner's threads.list, and a 401 for a synthetic bearer   3937ms
✓ the owner's WebSocket round-trips over TLS: the same participant, the same threads, and a refusal for a bad bearer 1600ms
✓ a proxy that drops the upgrade keeps every HTTP route and loses the WebSocket: the mutation the proof rests on      928ms
✓ the client trusts only the CA this run generated: without it nothing reaches the proxy, over HTTP or a WebSocket   1456ms
Test Files 1 passed (1) · Tests 4 passed (4) · 13.21s
```

The red the mutation produces, with `header_up -Upgrade` temporarily added to this `Caddyfile` and the same file run:

```
FAIL deploy/test/vps-tls-proxy.system.test.ts > … > the owner's WebSocket round-trips over TLS
AssertionError: the proxied WebSocket answered instead of answering: Disconnected
  ❯ deploy/test/vps-tls-proxy.system.test.ts:175 (answered)
  ❯ deploy/test/vps-tls-proxy.system.test.ts:355
```

The HTTP case passed in the same run, which is why the WebSocket assertion, not the HTTP one, is what proves the proxy
forwards the upgrade. The third case keeps that red alive: it derives the same mutation from this `Caddyfile` at run
time, so a Caddy that stopped needing the forwarding would fail it instead of passing quietly.

## What this does not prove (plans/17 D6)

D6 asks for a deployment behind TLS serving the same contracts. This is the controlled half; the rest stays open:

- **No provisioned host.** Both ends run on this machine, on loopback. Nothing here installs, reboots or configures a
  VPS, and no `notre serve` daemon, systemd unit or container is exercised.
- **No public DNS or certificate.** The name is `localhost` and the certificate comes from Caddy's internal CA, not from
  ACME. Nothing here says what a real domain's certificate or renewal does.
- **No firewall, no host account, no global trust.** The proxy binds `127.0.0.1` (asserted, not assumed), ports come from
  the kernel, and the generated CA is passed to one child process instead of the system store.
- **One proxy, one upstream.** Caddy's HTTP/1.1 and HTTP/2 reverse proxy is the terminator; nginx, Cloudflare, a load
  balancer, or a proxy that rewrites paths or headers is not covered. HTTP/3 is switched off: the transport's WebSocket
  has no equivalent there.
- **A client's trust store, not a browser's.** The HTTPS and WSS calls come from a Node client (`fetch` and the global
  `WebSocket`); a browser's page, mixed content rules and cookie behaviour are not part of this run.
- **The contracts proven are `/health`, `threads.list` over HTTPS and one WebSocket invoke.** Artifact uploads, the MCP
  endpoint, federation mounts, the served web UI and long streams are not routed through this proxy here.

The D6 row in plans/17 stays open until a provisioned host with a real name and certificate repeats these three calls;
this file is the part that runs on every machine.
