# drop

Send one thing — a text, a file, or a sealed secret — to one recipient: the owner's paired device, a person in a
thread, or another installation. Every target kind is authorized by an existing policy, and nothing in the core depends
on Tailscale: the same code serves a phone over the relay, a laptop on a LAN address, a federation peer and a browser on
the served UI.

This is chunk D1 of `.tmp/plans/share-drop.md` in the planning workspace: the core only. Runtime wiring and exposure
groups are D3, the CLI is D4, peer delivery and the outbox are D5, the web island is D6. The plugin ships **off by
default** until the two-installation proof (D8) passes.

## What a send does

1. Resolve the target and authorize it (`targets.ts`): a `device` comes from `devices.list` (the owner's own devices, or
   a device whose exposure carries `drop.send`); a `participant` is `threads.access` checked twice, as the caller
   (`queue`) and as the recipient (`read`); a `peer` is another installation named by its did, stored as `queued` for
   D5's outbox.
2. Check the payload: text is at most 64 KiB of UTF-8, a file at most `maxBytes`, and a client-chosen `id`/`expiresAt`
   is honoured so a locally sealed secret's header covers the row it lands in.
3. Store the row and, for a file, the bytes through `artifacts.put` (holder `drop:<id>`, TTL = the drop's TTL).
4. Announce one notification through `notify.ts` — the single call site a future neutral `notifications.publish` replaces.
   The body is the sender's note (or an 80-character preview of a text drop when `preview` is on), never the payload and
   never a secret.

## Secrets

A secret is sealed with X25519 + HKDF-SHA-256 + AES-256-GCM (the relay channel's HPKE-shaped base mode, ported in
`seal.ts`), against the recipient's registered public key (`drop.keys.register`, bound to the caller's participant).
The AAD is the encoded header `{ v, dropId, recipient, kind, expiresAt }` and the HKDF `info` binds the drop, the
recipient and their key, so an envelope cannot be moved to another row, recipient or expiry. The server holds an
envelope it cannot read.

- `payload: { kind: 'secret', envelope }`: sealed on the sender's client. `drop.open` returns the envelope once
  (`viewOnce` defaults to true for secrets) and the page decrypts it locally.
- `payload: { kind: 'secret', ref: 'secret:ALIAS' }`: sealed here, through the runtime `Secrets`; the value stays
  `Redacted` and never reaches an output. The only path an agent can take, and only with `approveSecret: true`.
- `drop.accept { id, alias, confirm: true }`: the installation path — decrypt with `secret:DROP_KEY`, write through
  `secrets.set`, answer only `{ reference: 'secret:<ALIAS>', store, location }`, and clear the envelope. It fails closed
  with `no-secret-store` (nothing decrypted, nothing lost) when no secret store is loaded.

Agents are refused on `drop.open` and `drop.accept` of a secret by an `admit` guard (`agent-refused`), unless
`agentSecrets: true`; a text or file drop stays readable to them. The recipient always comes from `CurrentInvocation`,
never from input.

## Configuration (`drop` plugin options)

| Option         | Default | Meaning                                                                                         |
| -------------- | ------- | ----------------------------------------------------------------------------------------------- |
| `maxBytes`     | 20 MiB  | Largest file; never above `artifacts.maxBytes`, which refuses first.                            |
| `ttlSeconds`   | 86400   | Default lifetime, clamped to 60 s – 7 days.                                                     |
| `preview`      | `false` | Put an 80-character preview of a **text** drop in the notification body. Secrets never get one. |
| `receiveFrom`  | `known` | `known` / `ask` / `off`; the peer-acceptance policy is enforced by D5's delivery.               |
| `agentSecrets` | `false` | Let an agent open or accept a secret.                                                           |

## Operations

`drop.targets` (query), `drop.send`, `drop.list`, `drop.watch` (subscription), `drop.open`, `drop.accept`,
`drop.decline`, `drop.revoke`, `drop.keys.register`, `drop.keys.get`, `drop.audit` (owner only). Each one names, in its
description, who may call it and when; the refusals are `DropFailure` with a `reason` and the command that recovers.
Actor events (`sent`, `delivered`, `opened`, `accepted`, `declined`, `revoked`, `expired`, `refused`) land in
`drop_events`, newest 200 per read, and never carry a payload.

## Storage

Created by the first drop call, never at boot: `drops` (payload columns in the row, so a one-time open is one
`DELETE … RETURNING`), `drop_keys` (one public key per participant), `drop_events`. Expired rows are swept on every drop
call, at most 100 at a time; a file's bytes expire with the artifact's own TTL.

## Tests

`pnpm exec vitest run plugins/drop` — real kernel, real threads, members, participants, inbox, artifacts and secret-store
seam: a text drop, a sealed secret only the recipient opens once (with a sentinel proven absent from outputs, events and
rows), accepting into a secret store, expiry under `TestClock`, the oversize refusal, sanitized file names, and the
refusals (queue right, unreadable recipient, non-recipient, agent on a secret, peer target from an agent, audit owner,
decline/revoke).

`harness.ts` warms `participants` and `members` in sequence: on this base two lazy migrations racing inside one members
operation fail with `Failed to execute statement`. That is a repo-wide defect outside this plugin, not worked around in
production code.

## Not here yet

Runtime built-in wiring and exposure (D3), CLI (D4), peer delivery/outbox/installation key generation (D5), the web
island (D6), the activity scan and audit rendering (D7), two-installation proof (D8). `drop-taildrop` is D2 and is
strictly optional: this plugin never imports it and no setting assumes a tailnet.
