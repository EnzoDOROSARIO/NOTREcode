> Status (2026-11-29): **Chunks 1–2 landed; the device-code relay (chunk 3) is open.** Chunk 1: cf87df9884 (`ai-accounts` credential policy and the six `accounts.provision.*` contracts). Chunk 2: this change — a sealed delivery end to end, and a receiving machine that stores it as `secret:ALIAS`.

# secrets-provisioning: an agent hands a machine a credential without the owner carrying it

Owner (tracker F6): "really gotta find a way to let you [the agent] give credentials to fleet machines without me — `mao drop` + the secret CLI".

Base: `main@origin` after cf87df9884. The plan is versioned here because chunks 1 and 2 landed from a working plan kept outside the repo (AGENTS.md, Plans rule 4).

## Goal and evidence

1. A person provisions one AI account onto another machine they enrolled, without retyping a key there: plan → one owner approval → send → the machine stores it and its CLI reads `secret:ALIAS`.
2. `grep -rn 'accounts.provision' plugins` before chunk 1 found nothing; the pieces that existed were drop's sealed envelopes (`plugins/drop/src/seal.ts`), the default-deny credential policy of chunk 1 (`plugins/ai-accounts/src/provision-policy.ts`), the pairing registry (`devices.list`, `plugins/relay`), and the receipt table (`plugins/ai-accounts/src/provision-store.ts`).
3. Chunk 1 shipped the lifecycle and the policy but no delivery: `accounts.provision.send` answered `transport` after every check, so nothing left the machine and the refusal tests said so.

## Chunks

| Chunk | What it is | State |
| --- | --- | --- |
| 1 | The credential policy (data, deny by default) and the six `accounts.provision.*` contracts over a receipts table and an XState lifecycle: plan, the owner's one approval bound to the plan's digest, send, receive, revoke, list. No transport. | Landed cf87df9884 |
| 2 | The delivery: `send` seals the credential to the key the machine registered and hands the envelope to a `ProvisionTransport`; `receive` opens it on the target, writes it to the target's secret store as `secret:ALIAS` and records the arrival there. | This change |
| 3 | The device-code relay: a subscription CLI login is never copied, so `relay` provisioning starts the provider's CLI on the target with its own device code and follows it there. | Not started; `send` refuses `relay` with the reason and the recovery |

## Decisions

1. **Sealing is this plugin's own envelope, over Effect's WebCrypto primitives** — the same base mode as `plugins/relay/src/channel.ts` and `plugins/drop/src/seal.ts` (ephemeral X25519, HKDF-SHA-256, AES-256-GCM, header as additional data), but with a header that binds what a provisioning must bind: the receipt, the account and provider, the transfer, the machine, the alias, the approval digest and the lifetime. A drop header binds a drop id and a recipient instead, so reusing it would have left the alias outside the authenticated data. The primitives are adopted, not reinvented: `provision-seal.ts` builds the same `KeyAgreement`/`Kdf`/`Aead` layers the drop plugin builds.
2. **The machine's key comes from drop's registry** (`drop.keys.get`, and the machine registers its public half with `drop.keys.register`). One key per machine instead of two, and the machine that can already receive a sealed drop can receive a provisioned credential. The private half is read as `secret:DROP_KEY` through the runtime's `Secrets`, so it never leaves the machine and never prints.
3. **The transport is a Context service, not a new operation family**: `ProvisionTransport` in `provision-transport.ts`. Without one loaded, `send` refuses `transport` before the credential is even read. A transport carries bytes only and never unwraps an envelope. The relay provides it in chunk 3; the end-to-end test provides two in-process installations.
4. **The receive side is the same operation, with the delivery as an optional input**: `accounts.provision.receive { receipt, delivery? }`. Absent, it behaves exactly as before (nothing arrived on this machine); present, it opens the envelope, writes the secret and records a local `received` receipt naming what landed. No second table and no second operation: a delivery exists only in flight.
5. **A delivery changes state only after it left**: `send` marks the receipt `sent` once the transport answered, so a failed delivery leaves it `approved` and the owner can send it again. A receiving machine records `received`, which is final — a credential already there is removed on that machine (`mao secrets remove ALIAS`).
6. **Revocation is sender-side and checked before sealing.** A machine revoked after the approval is `not-enrolled` at `send` and the transport is never asked to carry anything; a revoked receipt never seals. Nothing on the receiving side can be recalled, and the refusal says so.

## Done criteria

1. `pnpm exec vitest run plugins/ai-accounts/test/provision-delivery.test.ts` — two installations in one process: one credential delivered, stored and resolved on the receiver; a machine revoked after the approval refused with nothing carried; an envelope sealed for another machine refused there with nothing written; an agent refused whatever the transport.
2. `pnpm exec vitest run plugins/ai-accounts/test/provision.test.ts` — the chunk-1 contract and refusal suite stays green.
3. A credential exists in plain text only inside the sealing call and inside the receiving machine's secret store: no receipt, envelope, answer or span carries it (asserted on the carried envelope, both receipts and every recorded span).

## Resume here

Chunk 3: the device-code relay for subscription CLIs (`send` with `transfer: 'relay'`), which starts the provider's CLI on the target with a device code and follows it there, so a Vibe, Claude, Codex, OpenCode or Copilot subscription is used by its own CLI on the machine that runs it (golden rule 7). Then the surfaces: a web panel over `accounts.provision.*` next to drop's, the CLI verbs, and evidence refresh (`MAOCODE_SCREENSHOTS=1`). Unverified today: no real relay frame carries a delivery (the test owns the hop), and `relay` provisioning has no test because it has no behaviour yet.
