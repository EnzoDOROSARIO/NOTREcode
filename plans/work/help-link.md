> Status (2026-11-27): **Partly landed**. Host consent, checked one-liner and session MCP: yzoyolwm, ytlnzvow, synqmtys; published-release path not established here.

# Plan: help-link (names OPEN) — "I help on your machine" and "someone helps on mine" — **APPROVED: build it all** (2026-11-26)

Base `main@origin` 08a6daa7. Executors: `node tooling/agent-workspace/main.ts <name>` → `/Users/astahmer/dev/maocode-threads/agent-<name>`.
Read AGENTS.md + PRINCIPLES.md first. `node --run <script>` (args after `--`), never `pnpm run`. Default test timeout 2 s.
Working names below are **placeholders**: `assist` = helper side, `get-help` = host side (§3: the user picks).

## 1. Goal and evidence (re-measured 2026-11-26 on 08a6daa7 + the x-device-scopes workspace)

Roles (fixed here, the old plan's "guest" was backwards): **host** = the machine being helped; **helper** = the person
(and their agent) acting on it. (a) helper invites a host with nothing installed; (b) a host (installed or not) lets a
helper in. One session machinery for both: the helper becomes a scoped, expiring, consented **device of the host**.
1. Existing: `plugins/relay` e2e channel (X25519+HKDF+AES-GCM, did-pinned, single-use link) — `SecureSession` is already
   carrier-agnostic (`send(plaintext, write)` / `open(record)`, `plugins/relay/src/channel.ts:130-135`); only `host.ts`
   (`runRelayHost`, `serveDevice` L64-184) and `client.ts` (`RelayWebSocket`) are tied to the relay WebSocket.
2. **In progress, not on main** (`agent-x-device-scopes`, `@` = "wip"): device `expiresAt`, `approve` grant, migration
   `002-device-lifetime`, `PairOptions` (`plugins/relay/src/pair-options.ts`: presets `view|drive|ui|admin`, `--expires 2h`),
   per-call expiry/approval guard. The old R1 chunk is **dropped**: this plan builds on it after it lands.
3. Gaps (`grep`, 08a6daa7): no SAS/short code; no pairing abstraction (`devices.pair` is the only method); no carrier
   other than the relay WebSocket; `apps/cli/build.ts:38-60` compiles the host platform only; no `.github/` on main.
4. CLI names already taken (`apps/cli/src/command-table.ts`): `share` (federation invitation, L717), `accept`, `pair`,
   `devices`, `identity`; `/help` is a TUI slash command (L950) next to `mao --help`: **`help` is unusable**.
5. Kernel seam for "pluggable methods" exists: `matchKey` + `impl({ match: { keys } })` (`plugins/backlog/src/plugin.ts:165-167`,
   `plugins/pools/src/contracts.ts:424-431`); list-by-aggregation via `finalize` (`plugins/runs/src/run-kind.ts:79`).

## 2. Decisions (user 2026-11-26 + mine, with reasons)

1. **Build it all; binaries on GitHub Releases; macOS + Linux first** (Windows DEFERRED, row in plans/17).
2. **Relay = the inviting installation's own `relay.url`** (any maocode user's; the helper's in (a), the host's in (b)).
   Never a relay we run. Agree with the lead: a hosted relay is an operator liability (abuse, uptime, money) and the
   relay already deploys per user (`deploy/alchemy.cloudflare.ts`). No `relay.url` → `assist.invite` fails with the hint
   "deploy your relay (deploy/README.md) or `mao config set relay.url …`; LAN-only works without one" (§5.3).
3. **Transport order (user): direct → hole-punched → relay.** LAN direct first, then iroh (direct or hole-punched), then
   the inviting installation's relay; the *same* maocode e2e handshake on every path; the chosen path is shown to both
   sides and can upgrade mid-session (§5.3). iroh becomes the **preferred** P2P carrier where it loads (§7), not a toy.
4. **Default host scope = `shell` + per-command approval by the host** (upterm `y/a/n`): reads (`fs.read|glob|grep`,
   `shell.output`) auto-allowed and logged; every mutation (`shell.run`, `fs.write|edit|applyPatch`, `processes.*`)
   waits for the host's `[y]es / [a]lways this session / [n]o` (timeout 120 s → deny). `--trust-session` starts in
   "always". `--scope files` is the stricter choice (no `shell.*`/`processes.*`, fs pinned to the cwd root); `read` =
   reads only. Reason for per-command default: the helper's *agent* issues calls fast; the host must see each one.
5. **Pairing is an operation family with pluggable methods** (§5.2); today's link pairing becomes method `link`.

## 3. Names — OPTIONS for the user (landscape → proposal)

| Product | "I help on your machine" | "Someone helps on mine" |
| --- | --- | --- |
| Windows **Quick Assist** | "Help someone" (helper gets a 6-digit code) | "Get help" (types the code) [MS Learn](https://learn.microsoft.com/en-us/windows/client-management/client-tools/quick-assist) |
| Chrome Remote Desktop | "Give Support" (types the code) | "Get Support" → "Generate Code" [Google help](https://support.google.com/chrome/answer/1649523) |
| TeamViewer / AnyDesk | "Control remote computer" / "Remote desk" | "Allow remote control" / "This desk" (ID + password) |
| upterm / sshx / tmate | `ssh …` (join) | `upterm host`, `sshx` (run), `tmate` |
| VS Code Live Share / Zed | "Join" | "Share" (Zed: "Share project" in a channel) [Zed](https://zed.dev/docs/collaboration/channels) |
| Warp | open link | "Share session" (via Warp servers) [Warp](https://docs.warp.dev/agent-platform/local-agents/session-sharing/) |
| VS Code tunnels / t3code / opencode | — (same account only) | `code tunnel` / "Connect" + "Sharing & access" / `pair`, `machine add` |

Nobody pairs an agent with someone else's machine; Quick Assist's words are the ones non-developers already know.
Options (CLI helper side / CLI host side — UI labels):
1. **`mao assist` / `mao get-help` — "Assist someone" / "Get help"** ← recommended (Quick Assist vocabulary, verbs, no
   collision; `mao assist invite|join|list|end`, one-liner runs `mao get-help --invite …`).
2. `mao support give` / `mao support get` — "Give support" / "Get support" (CRD; one noun group, more corporate).
3. `mao visit` / `mao let-in` — "Visit a machine" / "Let someone in" (plain, but "visit" hides that you act).
4. `mao lend-a-hand` / `mao ask-for-help` — friendly, long to type.
5. `mao join` / `mao host` (upterm) — short, but `join` reads as joining a thread/org and `host` clashes with "host" in
   compute/fleet. Rejected: `help` (taken), `share` (taken by federation), `invite` (members invitations), `guest`
   (means the visitor to most people — the opposite of the old plan's use).

## 4. What maocode has (unchanged facts, short)

Device pairing over the relay (`mao pair`, `devices.*`), exposure groups (`packages/runtime/src/exposure.ts`), members
roles, federation capabilities, fleet workers, LKG (detail: `plugins/relay/README.md` and the x-device-scopes README
diff). The reverse "is mostly built" via
`mao pair --scope ui --expires 2h` once x-device-scopes lands; this plan adds consent, per-command approval, live log,
pluggable pairing methods, P2P carriers and the no-install host.

## 5. Design

### 5.1 Session (both directions)
1. Host runs `mao get-help [--scope shell|files|read] [--minutes 60] [--trust-session] [--method link|code] [--invite <blob>]`.
   Installed maocode: uses the installation (its relay, its kernel). From the one-liner: a temp `MAOCODE_HOME`
   (`FileSystem.makeTempDirectoryScoped`), server profile in-process, `pluginLoad: 'off'`, removed on exit.
2. **Consent screen** before dialing: helper name/did (from the invite), relay host, transports, scope as verbs, minutes,
   approval mode, log path. Enter = allow.
3. Host mints `pairing.offer` (method from flag; `--invite` = auto-delivery §5.4), the helper accepts, both screens show
   the **SAS** (`XXXX-XXXX`) and the **path** (`direct (LAN) 2 ms` / `direct (iroh) 31 ms` / `via relay.example.com`);
   host answers y/N → until y, the assist plugin's `admit` denies every call from that device.
4. Live log + JSONL audit (`./mao-get-help-<ts>.log`), per-command approval (§2.4), Stop (`q`, Ctrl-C, timer) = revoke
   device, close carriers, delete temp home, print the audit path. Nothing persists, no service, no `~` writes.
5. Helper surfaces: web app (pair page + palette), `mao assist join <link|code>`, `mao assist mcp <name>` (stdio MCP
   bridge → host tools via transport `invokeById`, `packages/transport/src/client.ts:68`) so any agent gets the host's
   `shell.run`/`fs.*`. Ops `assist.invite|join|list|end` are exposed everywhere (golden rule 3).

### 5.2 Pairing protocol (new plugin `plugins/pairing`, contracts only + CLI; kernel unchanged)
1. `pairing.methods` query → `PairingMethod[] { id, label, presents: ('link'|'qr'|'code'|'text')[], needsOwnerDecision }`
   (each method plugin `finalize`-appends its row, like `runs.kinds`).
2. `pairing.offer` mutation, `matchKey: i => i.method` — input `{ method, grant: { expose, deviceTtlSeconds?, approve? },
   ttlSeconds?, carriers?: CarrierKind[], peer? }` → `Offer { id, method, expiresAt, present: [{kind, value}], reach }`.
3. `pairing.accept` mutation, `matchKey: i => i.method` — `{ method, value, name }` → `{ installation, deviceId, sas,
   path, credentials: secret ref }` (credentials stored server-side or in the browser store; never printed).
4. `pairing.requests` query + `pairing.decide { request, allow, confirm }` mutation (owner side; for methods with
   `needsOwnerDecision` and for every SAS confirmation). `pairing.watch` stream `{ offer }` → `Waiting | Requested
   { code, name } | Paired { deviceId, sas, path } | Expired | Refused`.
5. Methods (impls contributed by their plugins, `match: { keys: [id] }`):
   1. `link` (relay plugin, **existing behavior**): `devices.pair` + `pairDevice`; presents link + QR (QR is a
      rendering, not a method). `mao pair` keeps its flags and calls `pairing.offer { method: 'link' }`.
   2. `code` (relay plugin, new; t3code `K7QM-2XFD` model): the offer presents a reusable *door* (did + rendezvous +
      reach, **no secret**); the joiner opens a channel in a new `request` mode (no PSK, did pinned), shows the SAS as
      its code; the owner sees `Requested { code }` and approves `pairing.decide` after comparing. A MITM must match a
      40-bit SAS in one online try; door expires with the offer; 5 denied/expired requests burn it.
   3. `invite` (assist plugin): helper-minted one-liner, §5.4.
   4. CANDIDATE (not in this plan, note in the README): `github` keys (upterm `--authorized-user github:x`: pin the
      helper's Ed25519 keys from `github.com/<u>.keys`), `lan` (mDNS discovery), typed short code with CPace (Quick
      Assist direction, needs a relay nameplate table + `@noble/curves`).
6. `devices.*` stays the registry every method writes to; x-device-scopes' expiry/approve/scope apply unchanged.

### 5.3 Carriers and path ladder
1. Extract `Carrier { incoming: Stream<Uint8Array>, write, close, path: SubscriptionRef<Path> }` from `host.ts`/`client.ts`;
   the channel handshake + device auth + transport frames run on any carrier (opencode does the same over iroh:
   `~/.references/opencode/packages/core/src/machine/iroh.ts:8-14`, 2-byte length framing).
2. Carriers are pluggable ops `carriers.listen` / `carriers.dial` (`matchKey: kind`): `relay` (existing WebSocket),
   `lan` (plain WebSocket on the LAN IP, port 0, only during a session), `iroh` (§7).
3. An offer's `reach` lists candidates: `[{lan, url}, {iroh, addrs, relayUrl?}, {relay, url}]`. The joiner races them
   happy-eyeballs style: `lan` at t=0, `iroh` at t+250 ms, `relay` at t+1.5 s; first completed handshake wins, losers
   are closed. When the winner is `relay` and an `iroh` dial later succeeds, the session moves (new channel `resume`
   on the direct carrier, old one closed) — v2, behind `assist.upgradePath` (default on once proven).
4. `Path = { kind: 'lan'|'iroh-direct'|'iroh-relayed'|'relay', rttMs?, via? }` shown in `get-help`'s status line,
   `assist list`, `devices list`, `relay.status`.

| Status | LAN transport decision |
| --- | --- |
| DECIDED | Use an opt-in TCP carrier for code pairing. The listener signs the dialer's nonce, the advertised address and the rendezvous under the installation DID. The encrypted channel still authenticates the device and requires owner approval. No seed sharing or multicast. Direct reconnects and portal streams are outside this slice. |

### 5.4 Invite flow (a), nothing installed on the host
1. Helper `mao assist invite [--scope shell] [--minutes 60]`: mints a **peer** pairing on the helper's installation
   (`devices.pair { peer: true, expose: ['assist.deliver'], ttlSeconds: 600 }`, existing) and prints a self-verifying
   one-liner per OS (macOS/Linux): `d=$(mktemp -d) && curl -fsSLo "$d/mao" <release>/mao-<os>-<arch> && echo "<sha256>  $d/mao" | shasum -a 256 -c - && chmod +x "$d/mao" && "$d/mao" get-help --invite <blob>; rm -rf "$d"`
   (`<blob>` = peer link + helper name + requested scope/minutes; the host's consent screen can narrow, never widen).
2. Host: consent → `relay.pair` with the peer link (existing, proves the temp installation's did) → calls
   `assist.deliver { offer }` on the helper over that peer channel (the only op the peer grant exposes) → the helper's
   impl runs `pairing.accept { method: 'link' }` → SAS on both screens → host y/N.
3. Fallback when delivery fails: host prints link + QR + code, the helper runs `mao assist join …` (method `link`/`code`).

## 6. Threat model
1. Link/invite leak: single-use + TTL + SAS compare + host y/N; the invite carries no host secret (it is the helper's
   peer link with `expose: ['assist.deliver']` only).
2. Phishing "run this": consent screen names helper, relay and scope before any dial; per-command approval by default;
   docs: "only from someone you are talking to right now". Residual accepted (same as sshx/upterm).
3. Supply chain: hash in the one-liner (helper-pinned), `SHA256SUMS` + minisign signature on the GitHub release.
4. P2P paths: every carrier runs the same e2e handshake (iroh's QUIC-TLS is an extra layer, not the trust anchor).
   Direct paths reveal each side's IPs to the other; iroh via n0 relays also reveals IPs + endpoint ids to n0 (opt-in,
   §7); the WS relay reveals IPs to the relay operator. Path downgrade (UDP blocked → relay) costs latency, not secrecy.
   The `lan` listener answers nothing before a valid handshake, binds only while a session is open, port 0.
5. Scope creep: `shell` = full user account (said on the consent screen); `@admin` never in a host scope; `files`/`read`
   pin `fs.*` to the cwd root; expiry from x-device-scopes; per-command approval.
6. Out of scope: GUI sharing, unattended access, sudo forwarding, Windows (DEFERRED), a relay we run.

## 7. iroh assessment (2026-11-26) — re-check of README "Iroh: deferred" (`plugins/relay/README.md:99-113`)
1. **1.0 shipped 2026-06-15**, wire- and API-stable, QUIC multipath + NAT traversal; ~95 % of bytes go direct
   ([iroh 1.0](https://www.iroh.computer/blog/v1)). License **MIT OR Apache-2.0** (`npm view @number0/iroh` → 1.2.0).
2. **Node bindings are official** again: `@number0/iroh` (napi-rs, prebuilt) for darwin-arm64, linux x64/arm64
   (gnu+musl), win32; **no Intel Mac**; Node ≥ 20.3; Bun "likely works, untested"
   ([JS docs](https://docs.iroh.computer/languages/javascript)). **Proof it works in a Bun-compiled CLI**: opencode
   embeds `@number0/iroh` 1.2.0 per target (`~/.references/opencode/packages/cli/script/build.ts:168-180`) and keys the
   endpoint with its identity seed (`core/src/machine/iroh.ts:51`) — so "two key systems" is gone: iroh endpoint id =
   our installation/device Ed25519 key.
3. **Browsers: still relay-only**, via a self-built WASM crate (no npm package); workerd has no UDP
   ([WASM docs](https://docs.iroh.computer/deployment/wasm-browser-support)). So the claim "browsers can't open it" holds
   for *direct* paths; the phone web app stays on the WS relay (or `lan` WebSocket on the same Wi-Fi).
4. **Relays:** hole punching needs an iroh relay for coordination. n0's public relays are rate-limited and "meant for
   development and hobby use" ([rate limiting](https://docs.iroh.computer/relays/rate-limiting)); self-hosting
   `iroh-relay` is possible on the VPS deploy (`deploy/alchemy.vps.ts`), not on Durable Objects.
5. Verdict: **preferred carrier on macOS-arm64/Linux CLIs**, behind config `carriers.iroh.relay: 'own' | 'n0' | 'none'`
   (default `none` = iroh direct/LAN only until the user answers Q3; `n0` is an explicit opt-in to a third party).
   Package as an optional plugin `plugins/carrier-iroh` (loads lazily; a missing binding = carrier absent, ladder skips it).

## 8. Chunks (lanes run in parallel; within a lane, in order). Each chunk = one jj revision, Conventional Commit.

Start now in parallel: **R1, P1, I1, B1**. x-device-scopes must land before R1 touches `host.ts`/`plugin.ts`.

### Lane R — relay internals (flash-1, sequential; files `plugins/relay/src/{channel,host,client,store,plugin,contracts}.ts`, `plugins/relay/test/*`)
1. **R1 SAS**: `channel.ts` export `sasOf(transcriptHash: string): Effect<string>` = first 40 bits of SHA-256(`"maocode-relay/1 sas"` ‖
   hash) as Crockford base32 `XXXX-XXXX`; `Paired` host event + `pairDevice` result carry `sas` (not stored). Test
   `test/sas.test.ts` (handshake setup from `channel.test.ts`): both sides equal; two pairings differ; format regex.
   Before: import fails. Check `pnpm exec vitest run plugins/relay/test/sas.test.ts plugins/relay/test/channel.test.ts`.
2. **R2 Carrier**: new `src/carrier.ts` (`Carrier`, `Path`); `serveDevice` takes a `Carrier` instead of `mailbox/send`;
   `RelayWebSocket` builds on a client `Carrier`. Pure refactor: `pnpm exec vitest run plugins/relay` and
   `--project system plugins/relay/test/relay.system.test.ts apps/cli/test/relay.system.test.ts` unchanged.
3. **R3 code method**: `PairingMode` gains `request`; store table `relay_requests` (migration `003-…`, append only);
   host answers `Requested { code }` and waits for `pairing.decide`; tests: approve → paired; deny → `Refused`; wrong
   did (relay swaps key) → handshake fails; 6th request on a burned door refused. Needs P1 contracts.
4. **R4 `link` + `code` impls** of `pairing.offer|accept` in `src/pairing-methods.ts`, wired in `plugin.ts`;
   `mao pair` calls `pairing.offer {method:'link'}`; `apps/cli/test/relay.system.test.ts` + artifact unchanged.

### Lane P — pairing contracts (flash-2; files `plugins/pairing/**` new, `pnpm-workspace` entry if needed)
1. **P1** `src/contracts.ts` (§5.2 ops, Effect Schema), `src/plugin.ts` (`pairing.methods` base impl `[]`; no method
   impls), README, `test/contracts.test.ts`: a test plugin contributes method `fake` → `pairing.methods` lists it,
   `pairing.offer {method:'fake'}` routes to it, unknown method → typed failure with hint "`pairing.methods` lists the
   installed ones". Check `pnpm exec vitest run plugins/pairing`; `node --run audit -- plugins/pairing`.

### Lane A — assist (flash-3, after P1 + R1; files `plugins/assist/**` new, `apps/cli/src/commands/assist.ts`, `apps/cli/src/commands/get-help.ts`, one entry each in `cli.ts`/`command-table.ts`)
1. **A1 scopes + log**: `src/scopes.ts` (`read|files|shell` → op ids, `askOps`), `src/audit.ts` (`formatLine` ≤ 160 chars,
   JSONL append via `FileSystem`). Unit tests.
2. **A2 guard**: `src/plugin.ts` `contributeEach` admit on every op: calls from the session device's did → not confirmed
   → deny (hint "compare the 8-character code with the helper"); in `askOps` → `prompt` service (`Deferred` per call,
   test-drivable) `y|a|n`, timeout 120 s (config, `TestClock` in tests) → deny; log every call. Tests: unconfirmed deny;
   `n` denies and `shell.run` side effect absent; `a` lets the next two calls through without prompting.
3. **A3 `mao get-help`** (installed + `--invite` temp mode, §5.1): template `apps/cli/test/relay.system.test.ts`
   (loopback relay). `get-help.system.test.ts` (`it.live`, 20 s, reason in a comment): pair via `pairDevice`, confirm,
   `fs.read` ok, `shell.run echo hi` prompts → `y` → `hi` + audit line; after Stop the temp home is gone and the device
   reconnect is refused. Artifact `apps/cli/artifacts/get-help.txt` (link fragment redacted).
4. **A4 `mao assist invite|join|list|end` + `assist.deliver`** (§5.4) and **A5 `mao assist mcp <name>`** (bridge as in
   `plugins/mcp/src/server.ts:178-230`; test `tools/call shell_run echo` → `hi`).

### Lane I — iroh (flash-4; files `poc/iroh-carrier/**`, later `plugins/carrier-iroh/**`)
1. **I1 spike** (`poc/iroh-carrier/README.md` with numbers): `@number0/iroh` 1.2.0 under Node 24 and inside
   `bun build --compile` (copy opencode's per-target `require` plugin); two endpoints on loopback with `applyMinimal()`
   + `bindAddr('127.0.0.1:0')` echo 1 MiB; endpoint id from our Ed25519 seed equals the did:key's key; binary size delta.
   Unverified-by-CI: cross-NAT hole punch (needs two networks) → plans/17 row + manual recipe.
2. **I2 `carrier-iroh` plugin** after R2: `carriers.listen|dial {kind:'iroh'}` over one bi-stream, 2-byte length framing,
   `path` from `connection.paths()`; system test: relay pairing test re-run over the iroh carrier on loopback
   (`MAOCODE_IROH_OFFLINE`-style test reference like opencode's `Testing`, no env in prod code).

### Lane B — release binaries (flash-5; files `apps/cli/build.ts`, `.github/workflows/release-cli.yml` new, `apps/cli/README.md` section)
1. **B1** `build.ts --targets darwin-arm64,darwin-x64,linux-x64,linux-arm64` → `dist/mao-<os>-<arch>` via
   `--target=bun-<os>-<arch>`; `SHA256SUMS`; minisign step behind `MAOCODE_MINISIGN_KEY` (`secret:` ref, never printed).
   Workflow on tag `cli-v*` uploads to GitHub Releases. **Do not push, tag or publish** (lead asks the user).
   Check: `node apps/cli/build.ts --targets linux-x64` → file + sum line; `shasum -a 256 -c dist/SHA256SUMS`.

## 9. Do NOT touch
Other session: `apps/web/src/web/{main,errors,thread-panel,shell-actions}.ts`, `apps/web/src/web/views/{thread-view,thread-list-helpers}.ts`,
`apps/web/src/dev.ts`, `apps/web/README.md`, `plugins/webmcp/src/driver.ts`, `plans/28-*`, `.agents/skills/real-model-ui-qa`.
x-device-scopes (until it lands): `plugins/relay/**`, `apps/cli/src/commands/relay.ts`, `docs/reference/*`. Other wave-5
owners: `packages/runtime/src/{exposure,index,runtime-plugin}.ts`, `plugins/{threads,members,federation,fleet,agent-loop,runs,share-links}/**`.
`cli.ts`/`command-table.ts`: one appended entry per chunk; rebase after others; regenerate `docs/reference` via its script.

## 10. Traps
1. Load-induced `TestTimeoutError` ~2.4 s: rerun the file alone; never raise the global timeout.
2. No `node:*` imports; the iroh binding load is the one allowed adapter (`createRequire`) — list it in
   `packages/transport/test/no-node-imports.test.ts` with the reason, like `sandbox-runner.ts`.
3. A device's exposure ∩ the server's `server.expose`: the temp host config must serve the scope ops, or `shell.run`
   is refused for the wrong reason — assert the error tag.
4. Never log the device token, pairing secret, invite blob or link fragment outside the host's own terminal.
5. `withCliRuntime` loads project plugins from cwd: temp host runs `pluginLoad: 'off'` (cwd is untrusted).
6. macOS may prompt "accept incoming connections" for an unsigned binary listening (`lan`, iroh UDP) — record it in
   the I1 README; the ladder must still succeed via relay when the prompt is dismissed.
7. Intel Mac has no iroh binding: the build plugin returns `undefined` there; tests must not assume iroh exists.

## 11. Done criteria (per chunk, then once on the merged line)
1. The chunk's focused `pnpm exec vitest run …` → pass. 2. `pnpm exec vitest run plugins/relay plugins/pairing plugins/assist`
→ pass. 3. `node --run typecheck` 0 errors; `node --run lint` pass; `node --run fmt:check` clean; `node --run audit -- plugins/<new>`.
4. Docs: relay README (SAS, carriers, update "Iroh: deferred" → §7 verdict), pairing + assist READMEs, cli README
"Getting help" + artifacts, plans/17 rows (Windows, cross-NAT punch, two real machines, phishing UX), COMPARISON.md row.

## 12. Questions for the user
1. **Names** (§3): `assist` / `get-help` ("Assist someone" / "Get help") recommended; or 2–5.
2. Per-command approval: should reads also prompt (stricter), or stay auto-allowed + logged (recommended)?
3. iroh hole punching needs an iroh relay: allow **n0's public relays** as an opt-in (third party sees IPs, rate
   limited), or only a self-hosted `iroh-relay` on your VPS, or none (LAN direct + WS relay only)?
4. Live path upgrade (relay → direct mid-session, §5.3.3): in v1, or v2 after the ladder ships?
5. Release signing: minisign key now (who holds it, `secret:` alias), or SHA256SUMS only for v1?

## Decisions 2026-11-26 (user + lead) — these override the sections above

1. Names: `mao assist` (the helper starts a session for someone else's machine: prints a one-liner/code),
   `mao get-help` (the person who wants help starts it on their own machine: prints a code), and `mao join <code>`
   (the other side, in both directions). The code says which machine is the host; consent, approvals and the audit
   log always live on the host. UI: "Assist someone", "Get help", "Join".
2. Reads run without asking and are logged; every changing command asks the host (yes / always this session / no).
3. No relay operated by maocode or by the user, ever. Order: LAN direct → iroh direct (hole punching coordinated by
   n0's public iroh relays, which also carry traffic as the last fallback; data stays end-to-end encrypted; shown as
   `via n0 relay`) → the inviting installation's own maocode relay only if one is configured. `iroh.relays` can name
   a self-hosted iroh-relay instead of n0's; `iroh.relays: []` disables n0 entirely (LAN + own relay only).
4. Relay → direct upgrade mid-session: yes; iroh does it natively, so it ships with the iroh lane.
5. Release signing: SHA256SUMS plus GitHub artifact attestations (`actions/attest-build-provenance`, verified with
   `gh attestation verify`): no key for anyone to hold. minisign rejected.
6. Platforms: macOS arm64 + Linux first. Intel Macs have no iroh prebuild: they fall back to LAN + relay paths.
