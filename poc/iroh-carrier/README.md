# poc/iroh-carrier — does `@number0/iroh` carry our sessions?

Proves the plan's I1 claim ([.tmp/plans/help-link.md §7](../../.tmp/plans/help-link.md)): iroh 1.2.0's Node bindings load
under **Node 24 and Bun 1.4 on this Mac**, two endpoints bound from **our own Ed25519 installation seed** echo 1 MiB over
loopback **with no relay and no address lookup**, the endpoint id **is** the key our `did:key` embeds, and a
`bun build --compile` binary that embeds the binding still works — at a measured size cost.

Nothing here is product code; the carrier plugin (`plugins/carrier-iroh`, chunk I2) is built from what survives. Numbers
are from **Apple M4, 24 GiB, macOS 27.2, Node v24.11.1, Bun 1.4.2**, taken 2026-11-26 02:2x while the machine ran wave 5
(load average 24–38), so latencies are upper bounds, not best cases.

## Package

|                  |                                                                                                                         |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Version          | `@number0/iroh` **1.2.0** (`napi-rs`, prebuilt — no Rust toolchain)                                                     |
| License          | **MIT OR Apache-2.0**                                                                                                   |
| Wrapper          | 125,173 B unpacked (184 KB on disk), pure JS loader (`index.js` + `index.d.ts`)                                         |
| Native, this Mac | `@number0/iroh-darwin-arm64` 1.2.0 → `iroh.darwin-arm64.node`, **12,043,104 B** (12 MB)                                 |
| Registry fetch   | not in the pnpm store before this spike: `pnpm install` pulled the wrapper + this platform's binary, 5.41 MB of tarball |
| Declared here    | `dependencies`: `@number0/iroh`; `optionalDependencies`: the 7 prebuilds a release would embed (no darwin-x64)          |

Prebuilds published by 1.2.0 (`optionalDependencies`): darwin-arm64, linux-x64-gnu/musl, linux-arm64-gnu/musl,
linux-arm-gnueabihf/musleabihf, win32-x64-msvc, win32-arm64-msvc, android-arm64/arm-eabi.

**Intel Mac: no prebuild.** `pnpm view @number0/iroh-darwin-x64@1.2.0` → _No matching version found_; upstream's own page
lists macOS arm64 only ([JS docs](https://docs.iroh.computer/languages/javascript)). **Linux arm64: yes**, both `-gnu`
(19,381,599 B) and `-musl` (14,523,555 B); **Linux x64**: `-gnu` 20,007,044 B, `-musl` present. A missing binding is
`undefined` (the plugin below emits a `require` per target), and the carrier's ladder then skips iroh — the compiled
`mao-iroh-bench-absent` run proves that path stays a typed failure, not a crash.

## What the run does

`bench.ts` (Node or Bun):

1. loads the binding and times it,
2. restores the installation identity from a fixed 32-byte Ed25519 seed via `KeyIdentities` (the relay's and
   federation's code), and compares `EndpointId.toBytes()` with the public key inside that `did:key`,
3. has **iroh** sign canonical JSON and has our `did:key` verifier accept it (and reject a different payload),
4. binds two endpoints with `applyMinimal()` + `relayMode(disabled)` + `bindAddr('127.0.0.1:0')`, connects to the
   responder's bound socket with the responder's endpoint id, and echoes **16 × 64 KiB = 1 MiB** as 4-byte-length-framed
   messages (the real carrier uses 2-byte framing on one bi-stream),
5. binds two more endpoints and reads RSS, for the idle cost of holding a session.

`bench/compile.ts` (Bun) builds the same program twice with `bun build --compile` — once with the target's native package
`require`d by a bundler plugin (opencode's per-target trick), once with `loadIroh` returning `undefined` — then runs both.

## Measured

Echo is 1 MiB over loopback; medians of 7 runs each on the loaded machine (range in parentheses).

|                                                  | Node 24.11.1                                               | Bun 1.4.2             |
| ------------------------------------------------ | ---------------------------------------------------------- | --------------------- |
| binding load (`import` of the wrapper + `.node`) | 0.5 ms (0.3–0.8)                                           | 0.6 ms (0.2–2.4)      |
| endpoint bind (QUIC socket up)                   | 10.8 ms (7.2–135.6)                                        | 16.1 ms (7.7–51.2)    |
| **connect** (dial → open, loopback)              | **6.6 ms** (2.1–80.6)                                      | **7.0 ms** (1.4–39.3) |
| 1 MiB echo (send + read back)                    | 1772 ms (1307–3393)                                        | 668 ms (281–926)      |
| throughput on that echo                          | 0.6 MiB/s                                                  | 1.5 MiB/s             |
| selected path                                    | `127.0.0.1:…`, `isIp: true`, `isRelay: false`, rtt 0–28 ms | same                  |
| RSS, before the binding                          | 111 MB                                                     | 68 MB                 |
| RSS, wrapper loaded                              | +340–380 KB                                                | +270–690 KB           |
| RSS, two endpoints bound (idle session)          | 151 MB (**+40 MB over baseline**)                          | 121 MB (**+53 MB**)   |

The echo is slow on purpose-neutral framing: every byte the binding passes is copied through a JavaScript number array
(the wrapper's own limitation, which is why opencode reads 64 KiB at a time). Connect time is the number that matters for
the ladder: **single-digit milliseconds on loopback** (1–3 ms unloaded, 7 ms median here, 81 ms worst under load 40), so
`lan` → `iroh` at t+250 ms is a real race, not a formality.

Identity, identical on both runtimes and in the compiled binary:

```
did:key          did:key:z6MknMPNnbfMgsLj4nSUib4BjiPuvbZ4o7SRwQGcDU1nT9js
endpoint id      755c4cb9256ca7cdc4acfdc6cfeeda849017e5b9f9514e99191bd67e0b0d4276
equal?           true
iroh signature verified by the did:key   true   (a different payload: false)
```

### No relay, verified

`applyMinimal()` installs only the crypto provider; `relayMode(RelayMode.disabled())` states it. Checked, not assumed:
`lsof -a -p <pid> -i` on a process holding two offline endpoints shows **four UDP sockets and nothing else** (two per
endpoint: an IPv6 wildcard and the IPv4 loopback bind), and `watchHomeRelay` reports `null` for both endpoints, before
and 4 s after the bind. No TCP connection, no TLS to any relay. n0's public relays were never contacted.

### Binary size

`bun build --compile` of the same `bench.ts`, only `src/native.ts` differing:

| build                                      | bytes          | MiB       |
| ------------------------------------------ | -------------- | --------- |
| with `@number0/iroh-darwin-arm64` embedded | 74,478,834     | 71.03     |
| absent (`loadIroh` → `undefined`)          | 62,342,514     | 59.45     |
| **delta (iroh + the binding's glue)**      | **12,136,320** | **11.57** |

The compiled binary runs the full spike — identity check, signature cross-check and the 1 MiB echo — and exits 0 in
~1.8–2.0 s wall (a cold bind plus a cold read); the absent build prints `this platform has no @number0/iroh prebuild, so
the iroh carrier is skipped` and exits 1 in ~0.8–1.0 s.

## Run it

```sh
node poc/iroh-carrier/bench.ts                       # Node: one JSON line
bun  poc/iroh-carrier/bench.ts                       # Bun: same line
bun  poc/iroh-carrier/bench/compile.ts               # compiled binaries + size delta (writes dist/, gitignored)
pnpm exec vitest run poc/iroh-carrier                 # 3 tests: identity, cross-signature, 1 MiB echo
```

The test file skips itself on a platform with no prebuild (Intel Mac), so the suite never assumes iroh exists (plan §10.7).

## Limits (what this does not prove)

1. **Not cross-NAT, not cross-machine.** Both endpoints are on loopback with discovery off. Hole punching needs an iroh
   relay (`carriers.iroh.relay`), which the user has not decided (§12 Q3) — this spike never contacts one, so the number
   for a real WAN session is unmeasured. Manual recipe for a two-network run: two machines, `applyN0()` on both, one
   `EndpointTicket` exchanged by any channel, then `bun poc/iroh-carrier/bench.ts`; file the result in the I2 README.
2. **Browsers are not covered.** iroh's browser path is relay-only through a self-built WASM crate (no npm package);
   the phone web app stays on the WebSocket relay or `lan` (§7.3).
3. **macOS may prompt "accept incoming connections"** for an unsigned binary that binds UDP; the spike binds loopback
   only, so it did not prompt here. A carrier binding a wildcard address will, and the ladder must fall back to the relay
   when the prompt is dismissed (§10.6).
4. **Echo throughput is a binding limitation, not a network one** (JavaScript number arrays). A carrier should read in
   64 KiB frames, as opencode does.
5. Bun's binding load was measured inside a Bun _script_; Bun-compiled execution loads it through the plugin's `require`
   (proved above) but the wrapper's platform detection is bypassed there by design.

## Files

| file                                   | what                                                                           |
| -------------------------------------- | ------------------------------------------------------------------------------ |
| [bench.ts](bench.ts)                   | the measurement run (Node and Bun): load, identity, signature, echo, footprint |
| [src/echo.ts](src/echo.ts)             | offline endpoint bind, framed echo over one bi-stream                          |
| [src/identity.ts](src/identity.ts)     | installation Ed25519 seed ↔ iroh endpoint id, did:key public key               |
| [src/native.ts](src/native.ts)         | the binding behind one module, so a bundler can swap it per target             |
| [bench/compile.ts](bench/compile.ts)   | the compiled-binary size delta and the absent-binding path (Bun only)          |
| [test/iroh.test.ts](test/iroh.test.ts) | the three checks above, skipped where there is no prebuild                     |
