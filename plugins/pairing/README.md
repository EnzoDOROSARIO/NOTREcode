# @notrecode/pairing

How one person (and their agent) becomes a scoped, expiring, consented **device** of another installation, and how the
owner of that installation sees who is asking, compares the code and lets them in. This plugin is the contract and the
seam only: it ships **no method**, so it is useful exactly as far as the methods other plugins contribute.

A **method** is how an offer reaches the other side: a one-time link and its QR (`link`), a reusable door that presents a
short code the owner compares (`code`), or a helper-minted one-liner (`invite`). Each one lives in the plugin that can run
it — `link` and `code` in [`@notrecode/relay`](../relay/README.md), `invite` in `@notrecode/assist` — so this package never
learns what a carrier is, and the kernel stays free of the domain concept (AGENTS architecture 4).

The pairing itself ends in the devices registry: whichever method pairs, the device, its exposure, its expiry and its
approval are what `devices.pair` and x-device-scopes already answer. `pairing.*` adds what is missing around that: which
methods exist, what an offer shows, who is waiting for a decision, and what a client watches while it waits.

## Operations

One `exposeTools` declaration gives every unary operation an agent tool, an MCP tool, a generated `notre pairing …` command
and a web palette action. `pairing.watch` is a subscription and is classified `Internal` with its reason.

| Operation          | Kind         | CLI (generated)                                                                                                                                    | What                                                                                                                                                                                                                               |
| ------------------ | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pairing.methods`  | query        | `notre pairing methods`                                                                                                                            | The installed methods: `{ id, label, presents, needsOwnerDecision }`. A method plugin appends its row with a `finalize` (the `runs.kinds` pattern). Empty means this installation cannot pair.                                     |
| `pairing.offer`    | mutation     | `notre pairing offer <method> --grant.expose … [--grant.device-ttl-seconds n] [--grant.confirm] [--ttl-seconds n] [--carriers lan…] [--peer name]` | Mints an offer with one method: `{ id, method, expiresAt, present: [{ kind, value }], reach }`. `matchKey` is the method, so the impl named `method` runs. Runs only when the user asked.                                          |
| `pairing.accept`   | mutation     | `notre pairing accept <method> <value> --name <name>`                                                                                              | Joins an offer minted elsewhere: `{ installation, deviceId, sas, path, credentials }`, `credentials` a `secret:ALIAS` reference (never the credential). `matchKey` is the method. Runs only when the user asked.                   |
| `pairing.requests` | query        | `notre pairing requests [--method m] [--offer id]`                                                                                                 | Joiners waiting for the owner to compare the code: `{ id, method, offer, name, code, did, createdAt }`, oldest first. Aggregated: each method appends its own with a `finalize`, so one read covers every method.                  |
| `pairing.decide`   | mutation     | `notre pairing decide <request> --method m --allow/--no-allow --yes`                                                                               | Answers one request: `{ request, decision, deviceId }`. `confirm: true` (the CLI's `--yes`) is required, because the person who compared the code is the one who decides. `matchKey` is the method. Runs only when the user asked. |
| `pairing.watch`    | subscription | — (`Internal`: a client follows it; `pairing.requests` is the exposed read)                                                                        | One offer from the offering side: `Waiting`, `Requested` (with the request and its code), `Paired` (device, SAS, path), `Expired` or `Refused`. `matchKey` is the method.                                                          |

`Path` is the carrier a session actually runs on — `lan`, `iroh-direct`, `iroh-relayed` or `relay`, with an optional
`rttMs` and the `via` a person reads. `Reach` is what an offer lists so a joiner can race carriers: `Lan { url }`,
`Iroh { endpoint, addresses, relayUrl }`, `Relay { url, rendezvous }`.

`grant` is what the device will be: `expose` entries (empty means the installation's default), an optional
`deviceTtlSeconds`, an optional `approve` capability, and an optional `confirm` that holds the device until the owner
compares the code both screens show (the `link` method honors it; `code` makes the owner's decision its consent, so it
needs none). A method may narrow a grant, never widen it.

The SAS (`XXXX-XXXX`, 40 bits) is a code two people compare, never a secret a machine checks; an offer that leaks is
still useless without the owner's `pairing.decide`.

## Showing the code before the owner decides

A method's join derives the code at its handshake, which is before the owner answers. `pairing.accept` returns it only
when the decision is over, so a caller that prints it from the answer compares nothing: the person read it after the
door was already open. A method that can show it earlier resolves the optional `PairingCodes` service (like
`RelayCarriers` in `@notrecode/relay`) and calls `show(sas)` the moment the handshake fixes it; the caller provides it and
prints the code. `notre join` does, for both `link` and `code`; a remote caller that provides nothing still gets the code
in the answer, after the decision.

## Adding a method

A method plugin contributes three things and never touches this plugin or the kernel:

```ts
// 1. its row, for `pairing.methods` (a finalize appends it, like runs.kinds)
contribute(pairingMethods).finalize({ name: 'link', map: methods => Effect.succeed([...methods, row]) }),
// 2. its pending requests, for `pairing.requests`
contribute(pairingRequests).finalize({ name: 'link', map: requests => Effect.succeed([...requests, ...mine]) }),
// 3. its implementations, matched on its id, at strength 'normal'
contribute(pairingOffer).impl({ name: 'link', strength: 'normal', match: { keys: ['link'] }, run: mint }),
contribute(pairingAccept).impl({ name: 'link', strength: 'normal', match: { keys: ['link'] }, run: join }),
contribute(pairingDecide).impl({ name: 'link', strength: 'normal', match: { keys: ['link'] }, run: decide }),
contribute(pairingWatch).impl({ name: 'link', strength: 'normal', match: { keys: ['link'] }, run: watch }),
```

`strength: 'normal'` is not decoration: this plugin's own fallbacks are `default`, so a matched impl shadows them and an
unmatched method reaches the fallback, which fails with `PairingUnknownMethod { method, known, hint }` — that hint says
"`pairing.methods` lists the installed ones" instead of the kernel's bare "no implementation of pairing.offer applies".
A method impl left at `default` is an `ImplConflict` with the fallback.

`pairing.watch` and `pairing.decide` carry an explicit `method` field next to the id they act on (`offer`, `request`),
because the kernel routes on an input-derived key and an offer or request id alone does not name its method. `Offer.method`
is what a caller passes back.

## Test

`plugins/pairing/test/contracts.test.ts` is the proof the seam works without this plugin knowing any method: a fixture
method plugin appends a row, implements `offer/accept/decide/watch` matched on `fake`, and the test shows `pairing.methods`
listing it, each operation routing to it, an unknown method refusing with the typed failure and the installed ids, every
input and output encoding as JSON Schema, and every exposure entry decoding as an `Exposure` whose render turns a real
answer into lines.

```
pnpm exec vitest run plugins/pairing
node --run audit -- plugins/pairing
```

## What this package does not build

1. **No method.** `link` and `code` land with `@notrecode/relay` (lane R), `invite` with `@notrecode/assist` (lane A).
   Until then `pairing.methods` is empty and a method-scoped call refuses with `PairingUnknownMethod`.
2. **No store.** Offers, requests and their expiry live with the method that mints them; this package holds no table and
   does no I/O, so it costs nothing at startup (AGENTS "the fast path stays fast").
3. **No carriers.** `Reach`/`Path` are the vocabulary; carriers (`carriers.listen` / `carriers.dial`) and the path ladder
   come with the relay refactor (lane R2) and `@notrecode/carrier-iroh` (lane I2).
4. **No consent screen.** The y/N and the per-call approval of the paired device are the assist plugin's guard (lane A).
