# Pairing a Worker: the one-time code and the device's identity, 2026-12-27

Decision CF3 in [the plan](../plans/work/cloudflare-agents.md) is the rule of this page: **pairing stays the pairing we
have, and a Worker gets no more rights than a paired server.** Nothing below adds a second pairing, a second credential
or a second exposure check. This is a design, not built; it runs in local workerd only.

## What already exists

- `@notrecode/pairing` is the contract and the seam: `pairing.methods`, `offer`, `accept`, `requests`, `decide`, `watch`.
  It ships no method, so what can pair is what a method plugin contributes (`plugins/pairing/README.md`).
- `@notrecode/relay` contributes `link` (one-time link and its QR) and `code` (a reusable door whose code a person
  compares) in `plugins/relay/src/pairing-methods.ts`, and mints links with `devices.pair`'s own behaviour so the two
  cannot drift. Both end in the same registry (`devices.pair`, `devices.confirm`: `plugins/participants/src/plugin.ts`).
- The room a joiner knocks on is already deployed: `deploy/src/relay-object.ts` forwards opaque strings for
  `/v1/rendezvous/<id>?role=client`, stores nothing, and never sees a key or a plaintext frame.
- The app the Worker serves is the app a paired server serves: the same `makeTransportApp`
  (`packages/transport/src/server.ts:1255`), the same WebSocket upgrade for anything that is not `/invoke/:id`
  (`server.ts:1276`), the same 15-second credential recheck on an open stream (`server.ts:1259`).
- What differs today is one line: the Worker's caller table is built from one token,
  `layerStaticTokens` over a one-entry map (`deploy/src/worker-app.ts:59`), whose entry is a `service` participant with
  an empty scope. There is no device in a Worker, and no pairing method is composed into the profile
  (`worker-app.ts:35` takes `additionalPlugins` and nothing passes pairing yet).

## The flow, unchanged, with the one piece the Worker has to supply

1. **Offer.** The owner's own CLI calls `pairing.offer { method: 'code' }` on the Worker over `POST /invoke`, with the
   service token. The row it gets is the row `notre pairing methods` already prints: what the method shows, how long it
   lives, and where to knock (`relay.url`, the installation's rendezvous id, both from deploy configuration).
2. **Join.** A phone, or a second CLI, calls `pairing.accept { method: 'code', value }`, which opens one WebSocket to
   `<worker>/v1/rendezvous/<id>?role=client` — that is `RelayRoom`.
3. **Handshake.** The installation side of that room is the installation's own Durable Object: it opens the host socket
   of its own rendezvous through the `RELAY` binding, on the request that minted the offer, and closes it when its alarm
   has nothing left to keep. Frames stay opaque; the room still sees no key.
4. **Decide.** The owner compares the code (`pairing.requests`, `pairing.watch`) and answers `pairing.decide --yes`. That
   press is the consent: the SAS (`XXXX-XXXX`) is a code two people compare, never the credential.
5. **Identity.** The device becomes one row in the object's own tables: a credential the Worker stores hashed, its
   exposure and its expiry. A request presents it as the bearer the transport already reads, so
   `worker-app.ts:59` becomes a store-backed lookup answering the same `Authenticated` shape with `kind: 'device'`
   instead of `service`, and the profile's `expose` list is still the only thing a device may reach.

## What a Worker gives up, and what it must still refuse

- A device reaches at most the six exposed thread operations (`worker-app.ts:18`), and only what its own scope names.
  Nothing about the loop, uploads or the probe, unless that profile exposes them to devices as well.
- Only the methods that need no machine: `code` and `link` over the relay room. LAN and iroh direct have no meaning on
  a Worker, so their rows stay in the plugin, unused by that profile.
- The owner's token never becomes a device credential; a device can mint no offer and decide no request.

## What one yes admits

Stated once, because `code` is described elsewhere as a reusable door: **one yes admits exactly one device, bound to the
key that device showed in its handshake, and closes that offer.** The door is reusable — every offer opens the same
door — but an offer is spent by the decision it receives: a second joiner on a spent offer is refused, and the device it
would have become does not exist. The SAS the two people compare is never the credential.

## What a flood of joiners can do

The room answers anyone who knows its id, so the limits are part of the design, not tuning:

| Limit                    | Value  | What a refusal says                                                     |
| ------------------------ | ------ | ----------------------------------------------------------------------- |
| Requests waiting         | 8      | this offer already has its waiting requests; the owner decides on those |
| Owner refusals per offer | 5      | that offer is closed; mint a new one                                    |
| An offer's life          | 15 min | that offer expired; mint a new one                                      |

Three rules on top of the numbers, each with a test that fails before the limit exists:

1. **A flood cannot hide or replace the request the owner is reading.** Requests are listed oldest first with stable
   ids, and a ninth joiner is refused rather than pushing the first one out; the request the owner opened keeps its id
   and its code while they read it.
2. **A flood cannot keep the object awake.** A waiting joiner holds its own socket and nothing else: no polling loop, no
   alarm per joiner, at most the one alarm that expires the offer.
3. **An expired or spent offer admits nobody,** and its refusal does not say whether it existed.

## What a device is recorded as

Everything a device does is recorded as that device: the participant id its credential carries, `kind: 'device'`, so a
thread it writes shows the person it belongs to and never the service or the owner. Its credential is 32 random bytes,
shown once — in the protected field, never in a log, a trace, a command result or a test output — and stored hashed
(sha-256), the same way `apps/work-service/src/secret.ts` stores one.

- An expired or removed device is refused on an open WebSocket too, which is what `credentialRecheck` already does for
  every server — the store lookup is the only new part.

## What is missing, and the smallest fix for each

1. **Store-backed credentials.** One module that reads a device table through the same `Authenticate` service the
   transport takes, cached per object instance, plus tests that an expired device and a removed device are both refused
   on a new request and on an open stream. No change to `packages/transport`.
2. **A host socket inside the object.** The object has to be a client of its own rendezvous while an offer is open. The
   relay methods take effect's `Socket`; workerd has a global `WebSocket`, and effect provides
   `Socket.layerWebSocketConstructorGlobal` for exactly that, so this should need no new code — one test in local
   workerd is what proves it. If it does not work, `code` alone still pairs (the owner's decision arrives over HTTP);
   `link` and its QR wait.
3. **The plugins in the profile.** Nothing composes them there today: `pairing`, the relay's method contributions,
   `participants` (the device registry) and `relay`'s own store, on the object's SQLite, with `relay.url` and the
   rendezvous id from deploy configuration. One module, next to the loop's own opt-in.

## Order, smallest first

The handshake needs the installation on the other side of the room, so the host socket comes first and everything else
sits on top of it.

1. **The host socket inside the object,** one small local test: a Durable Object dials its own rendezvous through the
   `RELAY` binding, answers the room's challenge as the host, receives a frame a client sent, and drops the socket when
   the offer ends. If effect's `Socket` cannot run there, the test says so before anything is built on it.
2. **The two stores on the object's SQLite,** the second small test: relay's device store and the participant registry
   run their migrations and take a row on a Durable Object's database, unchanged.
3. **Then `code` end to end** — offer, join, compare, decide, a device credential used for one thread operation and
   refused for the next, with the three limits above proven by their own tests.
4. **Then `link`,** and with it the QR, on the same host socket.
5. **Not this step:** anything that widens what a device reaches.

The rest of this page is read from the files it names; the two first steps are the ones without proof today.
