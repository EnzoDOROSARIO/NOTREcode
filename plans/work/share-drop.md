> Status (2026-11-27): **In progress**. No Drop-specific chunk confirmed in the pinned main ancestry.

# Plan: drop — send text, files and secrets to my devices, teammates and the people in a thread

User 2026-11-27: "a plugin to easily send text messages, attachments, or pass secrets safely, in a chat or as a
notification, to devices in the Tailscale network" and "the same feature in multiplayer, in any mode where several
people collaborate (assist/get-help, invite, multiplayer threads, etc.)". Base `main@origin` de89f9e4 (planner workspace
`agent-p-share-drop`, read only). `notifications.md` does not exist; the notification-center plan is `notify.md`, and its
chunks A and B have landed (`plugins/inbox/src/categories.ts`, `plugins/inbox/src/web-push/*`, `plugins/inbox/ui/push.js`).

## 1. Goal and evidence (measured on de89f9e4)

1. Nothing sends a directed item to one recipient: `rg -n "drop\.|taildrop|wormhole|localsend" -i plugins packages apps`
   → 0 hits outside unrelated prose. What exists and is reused (never copied):
   | Need | Existing piece | Where |
   | --- | --- | --- |
   | my phones/browsers | relay devices, each a participant with its own did:key (Ed25519 seed in the browser's `localStorage`) | `plugins/relay/src/contracts.ts:17 Device`, `client.ts:29 DeviceCredentials` |
   | my other machines, other people's installations | federation peers, signed calls, `allowPeerOperations` | `plugins/federation/src/peer-contracts.ts:34`, precedent `plugins/agent-mail/src/plugin.ts:888` |
   | teammates | signed team roster | `plugins/team/src/roster.ts`, `team.list` |
   | guests in a thread | `guest:<inviteId>:<n>` principals, `@guest` ceiling | `plugins/invites`, `packages/runtime/src/exposure.ts:492` |
   | helper in get-help | a scoped, expiring relay device of the host | `plugins/assist/src/contracts.ts:5-14`, `apps/cli/src/commands/get-help.ts` |
   | who may read a thread | members policy, `threads.access` | `plugins/members/src/{policy,access}.ts` |
   | names, avatars | `participants.resolve` | `plugins/participants` |
   | online now | `presence.list` (per thread), `server.clients` (`@admin`, per session) | `plugins/presence`, `plugins/server-clients` |
   | bytes | content-addressed artifacts, `holder` + `ttlSeconds`, `maxBytes` 20 MiB default, magic-byte sniffing | `plugins/artifacts/src/{contracts.ts:86,options.ts:96,sniff.ts}` |
   | notification | `notifications.send` → categories → desktop / Web Push / in-app | `plugins/inbox/src/contracts.ts:178`, `categories.ts`, `web-push/` |
   | secret storage | `secrets.set` → keychain / Secret Service / 0600 file, values `Redacted`, never cross a transport; `secrets.lookup` Internal | `plugins/secret-stores`, `@maocode/runtime-contracts/secret-backends` |
   | crypto | `effect/crypto` X25519 + HKDF-SHA-256 + AES-256-GCM, layers in `relayCryptoLayer` | `plugins/relay/src/channel.ts:3,55,166,237-245` |
   | audit timeline | `activity.scan` seam | `plugins/activity/src/contracts.ts:113` |
   | in-thread files to everyone | `messages.send` attachments (already) | `plugins/artifacts/src/thread-attachments.ts` |
2. Gaps: artifacts has no streamed upload (`artifacts.put` takes `base64` in JSON; `path` is refused for remote callers),
   so v1 caps a drop at `artifacts.maxBytes`; a paired browser has no long-term encryption key (only an Ed25519 signing
   seed); no recipient key exists for an installation either (its did is Ed25519, signing only).
3. Tailscale on this machine: `tailscale 1.102.4`; `tailscale file cp --help` lists `--targets` (eligible targets) and
   `--name` (for stdin `-`); `tailscale file get [--wait] [--loop] [--conflict=skip|overwrite|rename] <dir>`.

## 2. Prior art (adopt / adapt / reject)

| Project | What it does | Decision |
| --- | --- | --- |
| **Taildrop** (`tailscale file cp`) | Files between devices of the **same tailnet user**, WireGuard end to end, no server, lands in the OS inbox (iOS/Android/macOS apps show it; Linux needs `tailscale file get`). No text, no secrets, no expiry, no audit, no recipient outside my own devices. | **Adapt as one channel** (`drop-taildrop`, opt-in): the free path to a device that does not run maocode. Never the secret path. |
| **Magic Wormhole** | PAKE (SPAKE2) over a short code: two humans agree a key out of band, one-time, then transfer. | **Adapt later**: the guest/stranger secret path when the recipient has no registered key (§8 q3). effect/crypto has no PAKE: v1 uses recipient keys only. |
| **LocalSend** | LAN discovery + HTTPS with self-signed certs, accept/decline prompt per transfer. | **Adopt the consent prompt**: an unknown sender's drop is a request until accepted. Reject mDNS discovery: tailnet + relay + federation already name peers. |
| **KDE Connect** | Paired devices exchange clipboard, files, notifications; plugin per capability. | **Adopt** "pair once, then send": relay devices are the pairing. Reject clipboard sync (always-on leak). |
| **AirDrop** | Receive from "Contacts only / Everyone for 10 minutes"; preview on the lock screen. | **Adopt** the receive setting (`drop.receiveFrom`); **reject** content preview on the lock screen for secrets. |
| **Pushbullet** | Push notes, links, files to my devices and friends; history. | **Adopt** the history list (`drop.list`) with expiry; reject a cloud store. |

## 3. Design (decided here; questions in §8)

1. **One core plugin `drop`, plus one opt-in channel plugin `drop-taildrop`.** Multiplayer is not a second plugin:
   a teammate, a thread participant, a guest and a get-help helper are all principals the core already authorizes
   through existing policy (members, federation capabilities, the team roster, relay device exposure). Separate
   plugins would duplicate the store, sealing, consent and audit. Taildrop is separate because it spawns an external
   CLI, reaches devices that run no maocode and must cost nothing when off (rule 10, "Writing plugins" 1).
2. **Target** (decoded once, `Target` union, `kind` tag):
   | kind | Names | Delivered by | Who may send |
   | --- | --- | --- | --- |
   | `device` | one of my relay devices (`deviceId`) | local row; the device's `drop.watch` | the installation owner, or another of the owner's devices whose exposure has `drop.send` |
   | `participant` | a human in a thread (`{ thread, participant }`) — local member, guest, assist helper device | local row | caller has `queue` on the thread, recipient has `read` (`threads.access` as each) |
   | `peer` | another installation (`installation` did, optional `participant`) — my other machine, a teammate, a federated thread participant | `drop.peer.deliver` peer op; sender outbox when unreachable | caller is a local human; the recipient installation enforces its own `receiveFrom` |
   | `tailnet` | a tailnet host (`host`) not running maocode | `drop-taildrop`: `tailscale file cp` | installation owner only; files and text only, never `secret` |
   The CLI and the share sheet accept a name; `drop.targets { query? }` lists candidates from every source with
   `{ target, label, online, secretCapable }` (devices: `devices.list` + `lastSeenAt`; thread humans: `presence.list`;
   peers: `team.list` + `capabilities.list`; tailnet: `tailscale file cp --targets`), deduplicated by participant id. An
   ambiguous name fails with the candidates as the hint (rule "every error gives a recovery path").
3. **Payload** `{ kind: 'text', text ≤ 64 KiB } | { kind: 'file', artifact } | { kind: 'secret', sealed: Envelope } |
   { kind: 'secret', ref: 'secret:ALIAS' }` + `note? ≤ 280`, `ttlSeconds 60..604800` (default 86400), `viewOnce`
   (default true for secrets, false otherwise), `thread?` (the chat it belongs to).
4. **Recipient keys (`DropKey`).** Each recipient that can hold a secret has one X25519 public key:
   1. installation: generated on first use, private key stored through `secrets.set { alias: 'DROP_KEY' }` (keychain
      where available), never in drop's tables; public key published by `drop.peer.key` as `{ key, signature }` signed
      by the installation's Ed25519 did (verified by the sender against the did it already pins);
   2. browser (paired device, guest, web login): WebCrypto X25519 key, **non-extractable**, in IndexedDB; the public
      key registered with `drop.keys.register` over the already-authenticated session, bound to `CurrentInvocation`
      participant (never input). Clearing site data loses pending secrets (they expire unread: documented);
   3. no key → `secretCapable: false`; sending a secret fails `no-recipient-key` with the hint "open maocode once on
      that device" (v1; PAKE code later).
5. **Sealing** (port of `channel.ts` primitives, HPKE-shaped base mode): ephemeral X25519 → shared secret → HKDF-SHA-256
   (`salt` = 32 random bytes, `info` = `maocode-drop-v1` ‖ dropId ‖ recipient participant id ‖ recipient public key) →
   AES-256-GCM, AAD = the encoded header `{ v, dropId, recipient, kind, expiresAt }`. Sealed **on the sender's client**
   whenever it can (CLI, web): the server sees only the envelope. `ref: secret:ALIAS` is sealed **server-side** by
   drop (resolves through the runtime `Secrets` service, value stays `Redacted`, never in a span) — the only way an
   agent can send a secret, and it never sees the value.
6. **Receiving a secret.**
   1. installation recipient: `drop.accept { id, alias, confirm: true }` decrypts with `DROP_KEY`, calls `secrets.set`,
      deletes the envelope, answers `{ ref: 'secret:<ALIAS>' }`. Never returns the value.
   2. browser recipient: `drop.open { id }` returns the envelope and, when `viewOnce`, deletes it in the same statement
      (`DELETE … RETURNING`); the page decrypts locally, shows it once with Copy, nothing cached.
   3. **Agents**: `drop.accept` and `drop.open` of a secret refuse a caller of kind `agent` (`admit` guard, reason
      `agent-refused`, hint "accept it yourself in the inbox, or allow `drop.agentSecrets`"); setting
      `drop.agentSecrets: false` default. An agent may receive the resulting `secret:ALIAS` reference only.
7. **Delivery.**
   1. local recipient: row in drop's store; `drop.watch` (recipient's stream) emits `Arrived`; always one
      `notifications.send { participant, title: '<sender> sent you a file|text|secret', body: note ?? '', url:
      '/?drop=<id>', thread?, source: { kind: 'drop', id } }`. Body never holds the text or the secret
      (`drop.preview: false` default; `true` puts ≤ 80 chars of a **text** drop in the body). Routing (desktop / push /
      in-app, sound) is the inbox categories' job: no default category added (config can add one matching
      `sources: ['drop']`).
   2. remote recipient: `drop.peer.deliver` (peer op, `allowPeerOperations`, entry `requires: 'drop.deliver'`); payload
      rides inline (≤ `maxBytes`). Unreachable → outbox row on the sender, retried with `Schedule.exponential('5 seconds')`
      capped at 10 minutes until `expiresAt`; status `queued → delivered → opened | accepted | declined | expired`.
   3. unknown sender (not a teammate, not a granted peer, not in a shared thread) under `receiveFrom: 'known'`
      (default) → refused at the door with `not-accepted` (no request spam); `receiveFrom: 'ask'` → a request row the
      recipient accepts or declines (LocalSend); `'off'` → refused.
   4. expiry: rows and their artifacts (holder `drop:<id>`, `ttlSeconds` = drop ttl) are swept at each drop call
      (bounded `LIMIT 100`) and by the artifacts prune; an expired drop answers `expired`, never the payload.
8. **Files.** Bytes go through `artifacts.put { base64, name, holder: 'drop:<id>', ttlSeconds }` (sealed bytes when
   the recipient has a key: media type `application/vnd.maocode.drop-sealed`). `drop.maxBytes` default 20 MiB, ≤
   `artifacts.maxBytes`. Filenames: `safeFileName` strips path separators, `..`, control and bidi characters
   (U+202A–202E, U+2066–2069), leading dots, Windows reserved names, trims to 255 bytes; the declared type is never
   trusted (sniff wins); executables/scripts/archives (`exe msi bat cmd ps1 sh command app dmg pkg jar scr lnk`)
   carry `risky: true` and show a warning, never auto-open. Saving to disk (CLI `--save`) writes with
   `com.apple.quarantine` on macOS. Malware scan: an `around` seam `drop.scan` (no implementation shipped; a ClamAV
   plugin can fill it).
9. **Audit and observability (rule 11).** Table `drop_events(id, drop, at, event, actor, target_kind)` events
   `sent|delivered|opened|accepted|declined|expired|refused`, newest 1000 per participant; contributes `activity.scan`
   kind `drop`. Spans `drop send|deliver|open|accept|expire|retry` with drop id, target kind, payload kind, size bucket;
   never text, filename, secret, endpoint.
10. **Authz of every operation** (each gets a denial test):
    | Op | Kind | Exposure | Rule |
    | --- | --- | --- | --- |
    | `drop.send` | mutation, "runs only when the user asked" | `@default`, `@guest` (participant targets in its thread only) | §3.2 table; agent callers: `device` (owner's own) and `participant` targets only; `ref` secrets need `approval: true` per call |
    | `drop.targets` | query | `@default` | caller sees only targets it may send to |
    | `drop.list` | query | `@default`, `@guest` | own inbox/outbox only, metadata only |
    | `drop.watch` | stream | `@default`, `@guest` | own drops only |
    | `drop.open` | mutation (consumes viewOnce) | `@default`, `@guest` | recipient only; secrets refuse agents |
    | `drop.accept` | mutation, `confirm: true` | `@ui` | recipient installation's local human; agents refused |
    | `drop.decline`, `drop.revoke` | mutation | `@default` | recipient / sender of that drop |
    | `drop.keys.register` | mutation | `@default`, `@guest` | binds to the caller |
    | `drop.keys.get` | query | `@default`, `@guest` | public key of a target the caller may send to (for client-side sealing) |
    | `drop.audit` | query | `@admin` | owner |
    | `drop.peer.deliver`, `drop.peer.key` | peer | no group (federation allowlist) | `drop.deliver` capability or roster membership (§8 q2) |
11. **Surfaces** (same operations everywhere, rule 3):
    1. CLI: generated `mao drop send|list|open|accept|…` plus hand command `mao drop <target> [file|-] [--secret]
       [--ttl] [--once] [--save <dir>]` (reads the file client-side, so it works with `--remote-url`; `--secret` reads
       a no-echo TTY prompt or stdin, never argv; seals locally with `drop.keys.get`).
    2. TUI: palette action "Send to…" over the same ops (later chunk).
    3. web: thread header and global "Send" island (target picker from `drop.targets`, text field, file picker, drag
       and drop, paste, secret field with reveal-once), `?drop=<id>` reveal view, inbox row link; PWA manifest
       `share_target` (`POST /drop/share`, multipart) so the phone's share sheet sends into maocode.
    4. mobile web: same island at 390 px, 44 px targets, bottom sheet.
    5. agents: `drop.send` tool ("send the build log to my phone") only when the user asked; MCP and palette for free.

## 4. Chunks (first four start together; files disjoint)

| Chunk | After | Files (only these) |
| --- | --- | --- |
| D1 drop core | — | `plugins/drop/**` (new): `package.json`, `src/{contracts,targets,seal,store,plugin,file-name,index}.ts`, `test/{seal,file-name,drop,authz}.test.ts`, `README.md` |
| D2 drop-taildrop | D1 contracts (frozen in §3; may start against them) | `plugins/drop-taildrop/**` (new): `src/{tailscale,plugin,index}.ts`, `test/{tailscale.test.ts,fake-tailscale.ts}`, `README.md` |
| D3 runtime wiring + exposure | D1 contracts | `packages/runtime/src/{drop-builtin.ts (new),builtins.ts (one entry),exposure.ts (drop ids in @default/@ui/@guest/@admin)}`, `packages/runtime/package.json`, `packages/runtime/test/drop-exposure.test.ts` (new), `pnpm-lock.yaml` (install only) |
| D4 CLI `mao drop` | D1 contracts | `apps/cli/src/commands/drop.ts` (new), `apps/cli/src/command-table.ts` (one entry), `apps/cli/test/drop.test.ts` (new), `apps/cli/artifacts/drop-session.txt` |
| D5 peer delivery + outbox + installation key | D1 | `plugins/drop/src/{peer,outbox,installation-key}.ts`, `plugins/drop/test/peer.test.ts` |
| D6 web island + reveal + share target | D1, D3 | `apps/web/src/web/plugin-ui.ts`, `apps/web/src/web/views/{drop-body,drop-component,drop-keys}.ts` (new), `apps/web/public/{manifest.webmanifest,sw.js}`, `apps/web/test/drop.system.test.ts` (new) |
| D7 audit + activity | D1 | `plugins/drop/src/audit.ts`, `plugins/drop/test/audit.test.ts` |
| D8 two-installation + phone proof | all | `apps/web/test/drop-collab.system.test.ts` (new), `apps/web/artifacts/drop-*.png` |

### D1 — drop core (copy the shape of `plugins/invites` + `plugins/presence`)
1. `contracts.ts`: `Target`, `Payload`, `Envelope { v: 1, ephemeral, salt, nonce, ciphertext, header }` (base64url,
   bounded), `Drop` view `{ id: drp_+16 base32, from, to, kind, name|null, size, risky, note, thread, status,
   createdAt, expiresAt, viewOnce }` (never payload), `DropFailure` reasons `forbidden|not-found|expired|too-large|
   no-recipient-key|agent-refused|not-accepted|storage|invalid` each with a hint; ops of §3.10 (peer ops in D5).
2. `seal.ts`: `seal({ recipientKey, header, plaintext })`, `open({ privateKey, envelope })` on effect/crypto
   (`KeyAgreement.x25519`, `Kdf.hkdfSha256`, `Aead.aes256Gcm`); layers like `relayCryptoLayer`.
3. `store.ts`: migrations `drops`, `drop_keys(participant PK, key, at)`; `consume(id, recipient)` = `DELETE … WHERE id
   AND recipient AND expires_at > :now RETURNING …`; sweep `LIMIT 100`.
4. `targets.ts`: resolution and authz of §3.2 for `device` and `participant` (calls `devices.list`, `threads.access`,
   `presence.list`, `participants.resolve` through the kernel; catch `ResolutionError` only → that source absent).
5. `plugin.ts`: send = authz → artifacts.put (files) → row → `notifications.send` (catch `ResolutionError` only →
   warning `inbox-off`) → event; `drop.watch` on bus topic `drop.arrived` filtered by `CurrentInvocation` participant;
   `admit` guard refusing agent callers on secret open/accept; `ref` secrets resolved through `Secrets`. Built-in,
   **off by default** until D8 passes (§8 q1), zero I/O at setup.
6. Tests first: `seal.test.ts` round trip, tampered header/ciphertext/wrong key → fail, header binds dropId (swap →
   fail). `file-name.test.ts`: `../../etc/passwd`, `a\u202Etxt.exe`, `CON.txt`, `.bashrc`, 300-byte name. `drop.test.ts`
   (real kernel: threads, members, artifacts, inbox, participants, drop): text to a participant → inbox row with no
   text in body, `drop.list` metadata, `drop.open` returns it; viewOnce secret opened twice → second `not-found`; expiry
   with `TestClock` → `expired` and artifact released. `authz.test.ts`: guest to a participant of another thread →
   `forbidden`; agent `drop.open` of a secret → `agent-refused`; agent `drop.send` to a `tailnet` target → `forbidden`;
   member without `queue` → `forbidden`; device without `drop.send` in its exposure → refused.
7. Done: `pnpm exec vitest run plugins/drop` green.

### D2 — drop-taildrop (opt-in, `enabledByDefault: false`)
1. `tailscale.ts`: `targets` = `tailscale file cp --targets` parsed (one host per line: ip, name, os/online columns —
   verify the format on 1.102.4 first and record it in the test fixture); `send({ host, artifact | text })` = `tailscale
   file cp --name <safeFileName> - <host>:` with bytes on stdin (`effect/process` `ChildProcess`, no `node:*`), timeout
   from settings (default 5 min), one span `taildrop send` (host hash, size bucket).
2. `plugin.ts`: contributes the `tailnet` target kind to `drop.targets` and an `impl` for drop's route seam for
   `kind: 'tailnet'` (scoped, rule 3); refuses `secret` payloads with hint "secrets go to a device running maocode";
   binary path setting `drop-taildrop.binary` (default `tailscale`); missing binary → `drop.targets` omits the source,
   `drop.send` fails with "install Tailscale or `mao plugins disable drop-taildrop`".
3. Tests with `fake-tailscale.ts` (a script on `PATH` recording argv and stdin, like other CLI fakes): targets parsed;
   send passes `--name` and stdin bytes; secret refused; non-zero exit → `DropFailure storage` with stderr tail (≤ 400
   chars). Opt-in real run `MAOCODE_TEST_TAILSCALE=1`.
4. Done: `pnpm exec vitest run plugins/drop-taildrop` green.

### D3 — runtime wiring and exposure
1. `drop-builtin.ts` (copy `invites-builtin.ts`): lazy load, `enabledByDefault: false`, settings schema
   `{ maxBytes, ttlSeconds, receiveFrom: 'known'|'ask'|'off', preview, agentSecrets }`; `drop-taildrop` entry likewise.
2. `exposure.ts`: drop ids into the groups of §3.10; `@guest` gains only `drop.send`, `drop.list`, `drop.watch`,
   `drop.open`, `drop.keys.register`, `drop.keys.get` (comment naming the caller).
3. `drop-exposure.test.ts`: `exposureOf(['@guest'])` ∩ drop = exactly those six; `drop.accept` ∉ `@default`;
   `drop.audit` ∈ `@admin` only; `drop.peer.*` in no group. Red before step 2.
4. Done: `pnpm exec vitest run packages/runtime/test/drop-exposure.test.ts packages/runtime/test/builtins.test.ts`.

### D4 — CLI `mao drop`
1. `drop.ts`: `mao drop <target> [file|-]` → `drop.targets { query }` (ambiguous → list + exit 2), reads the file or
   stdin client-side, refuses > `maxBytes` before upload, `drop.send`; `--secret`: no-echo prompt (TTY) or stdin, seals
   with `drop.keys.get` locally; never accepts the value as an argument. `--save <dir>` on `mao drop open <id>` writes
   with a safe name, refuses overwrite without `--force`, sets quarantine on macOS.
2. `command-table.ts`: one entry `path: 'drop'` (`remote: { via: 'remote' }`).
3. Tests: argv never holds the secret (spawned with a piped stdin); ambiguous target exit code and hint; oversize file
   refused before any call. Recording `MAOCODE_SCREENSHOTS=1` to `apps/cli/artifacts/drop-session.txt`.
4. Done: `pnpm exec vitest run apps/cli/test/drop.test.ts`.

## 5. Do not touch
`plugins/inbox/**` (route via config, not a new default category), `plugins/secret-stores/**` (only call `secrets.set`),
`plugins/artifacts/**` (streamed upload is a follow-up there, not a drop file), `plugins/relay/**`, `plugins/members/**`,
`apps/web/src/web/{main,thread-panel}.ts`, `views/thread-view.ts`, `plans/`, root docs, `tooling/*/caps.json`.

## 6. Done criteria (lead, once)
`pnpm exec vitest run plugins/drop plugins/drop-taildrop packages/runtime/test/drop-exposure.test.ts
apps/cli/test/drop.test.ts` green; D6/D8 system tests green with desktop and 390 px screenshots; `node --run typecheck`,
`node --run lint`, `node --run fmt:check` → 0 errors; `node --run audit -- plugins/drop`; plans/17 rows for the PAKE
path, streamed upload and the real-Tailscale run.

## 7. Traps
1. `node --run`, not `pnpm run`; args after `--`. 2 s default timeout; crypto under load: rerun alone before raising.
2. A secret never enters argv, a span, an error, an inbox body, `drop.list`, a log or a test snapshot; `Redacted` from
   the CLI prompt to `seal`. Grep the test output for the fixture secret as an assertion.
3. Rule 4: catch `ResolutionError` / the expected tag only; never `orElseSucceed` around authz or key reads.
4. Recipient identity always comes from `CurrentInvocation`, never from input (`drop.open`, `drop.keys.register`).
5. A paired phone calls as its own did (`notify.md` §10 q1): a drop "to my phone" targets the device participant, not
   the desktop human; `notifications.send` to that did reaches only that device's push subscription.
6. `artifacts.put base64` inflates 33 % inside one transport frame: check the frame limit before raising `maxBytes`.
7. `tailscale file cp --targets` output format is not a stable API: parse defensively, fixture from the real binary.
8. IndexedDB non-extractable keys survive reloads but not "clear site data": the UI says pending secrets are lost then.

## 8. Open questions (plan defaults in brackets)
1. Ship `drop` on by default once D8 passes? [off until D8; then on, since it costs nothing until used]
2. Do teammates get `drop.deliver` automatically on `team.join`, or only by explicit `capabilities.grant`? [automatic
   for roster members, revoked with `team.remove`]
3. Strangers/guests without a registered key: add a Magic-Wormhole-style code (needs a PAKE port, e.g. CPace) or a
   link-fragment key passed out of band? [defer; v1 says "open maocode once on that device"]
4. Receive from unknown senders: `known` default, `ask` opt-in? [yes]
5. Inbound Taildrop (`tailscale file get --loop` into drops so phone→laptop files land in the inbox)? [later, opt-in]
6. Max drop size above 20 MiB needs streamed artifact upload: plan it in artifacts? [yes, separate plan]

## Lead decisions

1. (user, 2026-11-27) Not everyone uses Tailscale. The drop core and every target kind must work with no tailnet: paired devices over the relay, LAN, federation peers, and participants over the served UI. Taildrop is at most an optional extra channel. Nothing in the core depends on it, and no setup step assumes it.

- (user, 2026-11-27) Runs anywhere (golden rule 6): the core of this feature must run on Cloudflare Workers / Durable Objects. No direct filesystem or process dependency. Storage, blobs, delivery and scheduling go through the existing pluggable contracts (effect/sql, the artifact store, the relay), and any CLI or OS integration (Taildrop, desktop notifications, keychains) is an optional adapter plugin, never a requirement of the core.
