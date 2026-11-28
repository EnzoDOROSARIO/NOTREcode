# LAN carrier — plan

Status: DRAFT (p-lan-carrier-2, 2026-11-27). Scope: `plugins/carrier-lan`, built-in entry (off by default), docs and proof.

## 1. What exists

### The carrier contract (`plugins/relay/src/carrier.ts`)

1. `Carrier` = `{ path: CarrierPath, receive: Effect<Uint8Array, CarrierClosed | CarrierMalformed>, send(record): Effect<void, CarrierWriteFailed> }`.
   Records are opaque bytes: a carrier never sees a key, a token or a plaintext frame.
2. `DirectCarrier` = `{ kind: 'lan' | 'iroh', listen({ identity }) → { reach: DirectReach, accept: Effect<Carrier> }, dial({ identity, installation, reach }) → Carrier }`,
   both scoped. `DirectReach` = `{ kind, addresses: string[], relayUrl? }`, what an offer lists.
3. `RelayCarriers` service: `current` (the registered carriers) and `register(carrier)` for the caller's scope. A carrier plugin registers in its setup,
   so disabling it unregisters it with the generation.

### How iroh and relay register and race

1. `carrierIrohPlugin` (setup) registers `irohDirectCarrier(carriers)` in `RelayCarriers` when its binding loaded.
2. Host side, `relay.serve` → `listenDirect` runs `carrier.listen` for every registered carrier, serves each accepted peer through
   `serveDevice` (same handshake, pairing, transport as a relay client), and lists the reaches in the offer (`devices.pair` / `relay.status.direct`).
3. Client side, `reachInstallation` (relay `client.ts`) builds `direct` candidates from the offer's reaches + this side's carriers in ladder order
   (`lan` before `iroh`), plus the relay as fallback, and calls `raceCarriers` (`relay/src/race.ts`): happy-eyeballs head starts
   (lan 0 ms, iroh 250 ms, relay 1500 ms; a later candidate starts as soon as every earlier one failed), first established wins,
   losers' scopes closed in the background, only the fallback's error reaches the caller.
4. Whatever wins, `openChannel` runs the identical end-to-end handshake (X25519 → HKDF over a transcript hash, installation Ed25519
   signature of the transcript, AES-256-GCM per direction, counters, ratchet, match code). A direct path changes latency, never trust.
5. `CarrierPath` is reported on both sides: `relay.status.devicePaths`, the `Paired` event, `describeCarrierPath` (`direct (LAN) …`),
   the portal channel's `path`, and the portal audit's `carrier` column.

Where the race applies today: a `code` join (`pairByCode`). Where it does not: `resume` sessions (`RelaySocket`, `openPeerChannel` in
`peer.ts`, `portals/attach.ts` all call `dialRelayCarrier` directly) — see §5.

## 1a. Progress

| Chunk                                                        | State | Evidence                                                                                                                             |
| ------------------------------------------------------------ | ----- | ------------------------------------------------------------------------------------------------------------------------------------ |
| §5.1 `dialInstallation` seam, `DeviceCredentials.reaches`, resume races it | DONE  | `plugins/relay/src/client.ts`; `plugins/carrier-lan/test/resume-lan.test.ts` (LAN resume, relay when no reach)                        |
| §4.10 portal attach races the link's reaches, audit names the carrier      | DONE  | `plugins/portals/src/attach.ts`, `plugins/portals/src/plugin.ts`, `plugins/relay/src/{config,host}.ts`; `plugins/carrier-lan/test/portal-lan.test.ts` |
| §5.1 "refreshed on every connect"                            | DEFERRED | A resume reuses the reach the join stored; a listener whose port changed is a stale candidate that costs its dial timeout. See [31-deferred](../31-deferred.md). |
| Host-side close over the LAN                                 | DEFERRED | Closing a portal ends the channel on the host, but the LAN socket outlives the device session, so the viewer's pending request waits instead of answering 502. See [31-deferred](../31-deferred.md). |
| §6 system proof over real processes                          | PARTIAL | `apps/cli/test/lan-serve.system.test.ts`: two real `mao serve` processes (ports 7390/7391, scratch homes) each list a LAN reach, and a real `mao join` in the other home pairs over it (`via lan`). A portal attach and a credential resume cannot be driven end-to-end by two processes yet: no CLI pairs an installation's own key as a peer, and `mao join` does not store the credentials a resume needs. See [31-deferred](../31-deferred.md). |

## 2. How a LAN peer is found

**Decision: candidate address exchange over the existing relay signalling (no multicast).**

1. The installation's LAN carrier binds `0.0.0.0:<port>` (ephemeral by default) and turns what it bound into dialable `host:port` strings:
   loopback first, then each non-internal IPv4 interface of the machine (`Host.networkAddresses`), then internal IPv6 if `hostnames` is on.
2. `listenDirect` already answers the reaches into the offer; nothing new must be invented: the offer carries
   `{ kind: 'lan', addresses: [...] }` next to the iroh reach, exactly as `relay.status.direct` prints it.
3. The joiner dials every candidate with a short timeout (default 1.5 s) and every candidate is a separate low-head-start race entry;
   the address that answers first wins, a `127.0.0.1`/`::1` candidate simply fails off-machine. Candidates that are hopeless
   (the installation's own address while the joiner is elsewhere) cost the dial timeout only, and the relay head start covers it.
4. **mDNS stays an option, off.** It would let a peer find an installation with no signalling at all (no relay at all), but it
   needs multicast (blocked on many corporate Wi-Fis, restricted on Apple platforms with a local-network permission) and a
   dependency. Not built here; the `DirectReach` seam is already enough for it later (an mDNS-discovered pair would produce the same
   `{ kind: 'lan', addresses }`).

## 3. Security

1. **Same end-to-end channel.** The LAN carrier moves opaque records only. `openChannel`/`acceptClient` run unchanged over it: the
   client pins the installation's did:key (from the pairing link / stored credentials), the installation signs the transcript,
   keys are X25519 → HKDF(AES-256-GCM), counters refuse replay/reorder, the match code is derived from the transcript. A LAN
   eavesdropper reads nothing but ciphertext and frame lengths.
2. **Never plaintext on the LAN.** Nothing outside `channel.ts` sees plaintext; the LAN frames are the same sealed records the relay
   forwards as base64url text, with a 2-byte big-endian length prefix.
3. **Peer key verification, three layers.**
   - The dialer pins the installation did from the offer (a relay/portal attacker cannot substitute an installation);
   - the installation verifies the device signature (`Resume`/`Pair`/`Request` auth) before any operation, exactly as over the relay;
   - the LAN carrier itself is bound to the paired key: the listener already has the installation's `identity` (its Ed25519 seed), so
     its `listen` answers only to a dialer that proves that same seed with an HMAC-SHA-256 challenge (`lan hello` signature).
     A joiner presenting another key (or none) is refused at the socket, before a channel record is read. Layer 6 also proves the
     **installation's** identity by signing the challenge, so a LAN impersonator cannot be talked to at all.
4. **No new secret, no token on the wire.** The challenge nonce is random per connection; the response is `HMAC-SHA-256(seed, nonce)`
   hex. A record of a session cannot be replayed on another connection (fresh nonce).
5. **Address exposure.** The offer lists private addresses of the installation, visible to whoever holds the pairing link (already a
   trusted secret). The device's carrier never dials anything it did not receive in an authenticated offer.
6. **Binds on all interfaces** (default), which is what a LAN path needs; `bindAddr: "127.0.0.1"` keeps it loopback-only (tests).

## 4. Build

`plugins/carrier-lan` (new workspace package `@maocode/carrier-lan`):

1. `src/config.ts` — `LanOptions` = `{ bindAddr (default 0.0.0.0:0), dialTimeoutMs (default 1500), hostnames (default true) }`, each with a
   description (the settings registry reads it).
2. `src/framing.ts` — 2-byte length framing shared by send/receive over a duplex byte stream; refuses > 65 535 B.
3. `src/identity-proof.ts` — challenge/response: `proveHello({ seed, nonce })` → hex HMAC; `verifyHello(...)`; constant-time compare.
4. `src/listener.ts` — `listen` binds via `effect/socket`'s `SocketServer` (Node: `NodeSocketServer.make` from
   `@effect/platform-node/NodeSocketServer`), accepts one peer per connection, runs the hello check, returns a `Carrier`; `via` = the
   remote `host:port` the peer dialed from the offer.
5. `src/carrier.ts` — `makeLanCarrier(options)` → `LanCarriers { settings, listen, dial }`; `LanCarrier` Context service; `lanCarrierLayer`.
   `dial` tries every address in the reach with `dialTimeoutMs` overall, first success wins, hello verified both ways.
6. `src/direct.ts` — `lanDirectCarrier(carriers)` mapping to `DirectCarrier` and relay errors (`CarrierUnavailable` when the address
   family/pairing key is unusable, `CarrierDialFailed` with a hint).
7. `src/plugin.ts` — `carrierLanPlugin(options)`: decode config, register in `RelayCarriers` when the service is there. Off by default.
8. `packages/runtime/src/carrier-lan-builtin.ts` — the built-in entry (`enabledByDefault: false`), `config: LanOptions`, manifest `net`,
   lazy import; added to `builtins.ts`.
9. Status: `relay.status.direct` lists the LAN reach; `describeCarrierPath` already prints `direct (LAN) host:port`; the portal audit's
   `carrier` column already has `lan`. Add the path to `mao relay status` output (already printed by `path` lines) — verify with a test.
10. Portal: `portals.attach` / the owner serve path take a reach; wire the LAN carrier into the portal stream's channel open so a portal
    stream races the LAN too (see §5 for the exact seam).

## 5. Seams this needs (minimal, general)

1. `plugins/relay/src/client.ts`: `reachInstallation` is already generic; `openChannel` already takes a `carrier`.
   `RelaySocket` (resume), `peer.ts` (`openPeerChannel`) and `portals/attach.ts` all dial `dialRelayCarrier` directly, so **a resume never
   races**. Add `reachInstallation` as an exported seam (`dialInstallation`) used by the resume paths when the joiner has a reach for the
   installation. Where the reach comes from on a resume: credentials carry the last reach that won (extended `DeviceCredentials`, optional
   field, so old credentials still decode), refreshed on every connect. This is the one contract change; it is additive and optional.
2. Nothing else: the offer, `listenDirect`, the race and the path reporting already exist.

## 6. Tests (failing first)

`plugins/carrier-lan/test/`:

1. `lan-pair-call-and-portal.test.ts` — two real installations on loopback (A serves through `relay.serve` against an in-process relay,
   B pairs from a `code` offer); assert `path.kind === 'lan'` on both sides (`relay.status.direct` lists the reach;
   the `Paired`/`Resumed` path is `lan`), then a `threads.list` call over the LAN carrier and a portal stream (`portals.connect` +
   mux records) whose audit event records `carrier: 'lan'`.
2. `peer-key.test.ts` — a joiner with a wrong installation key (or a device whose signature does not verify) is refused at the hello /
   at the handshake; no channel is established; the error names the recovery.
3. `fallback.test.ts` — the LAN reach lists an unreachable address (a closed port); the race falls back to the relay within the relay
   head start, `path.kind === 'relay'`, the LAN candidate's scope is closed.

## 7. Docs and catalog

1. `plugins/carrier-lan/README.md` (what it is, config, entries, security, limits).
2. `docs/catalog/carrier-lan.md` (front matter + use cases + key settings), `docs/reference/config.md` regenerated by `node --run regen`.
3. `plugins/carrier-lan/features.json` with proof pointing at the tests; `verification/features/caps.json` entry `carrier-lan: 0`.
4. Feature map row (`.agents/skills/verify-maocode/references/feature-map.md`) — the LAN carrier has no operation of its own; it joins the
   `relay` row's evidence, or its own row if `map --check` requires operations. Check first.
5. `packages/runtime/README.md` row for the built-in; `plugins/relay/README.md` path ladder mention.

## 8. Gates

typecheck, lint, fmt:check, `node --run regen -- --check`, `map --check`, `features:check`, `obvious:check`, `pnpm exec vitest run plugins/relay plugins/carrier-iroh
plugins/carrier-lan`, `packages/transport/test/no-node-imports.test.ts`.
