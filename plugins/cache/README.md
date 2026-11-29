# @maocode/cache

A shared result cache on this installation: the entries `tooling/cache` earns for a check or a test file, stored once and
read by every machine on the fleet.

Off by default (`mao plugins enable cache`). A machine that earns its own passes reads its local directory store; sharing
them with the fleet is a server's decision, because the server is where other machines read from.

## The wire API is Turborepo's

`mao serve` mounts `GET`/`HEAD`/`PUT /v8/artifacts/<key>` beside the transport, which is the same API the R2 Worker in
`deploy/` serves. `tooling/cache`'s one HTTP store speaks it, so a machine with no R2 credentials shares results over the
tailnet exactly as it would through the bucket. Nothing about the client changes; only `MAOCODE_CACHE_URL` and its token.

An entry is the prototype's JSON document, stored byte for byte (a signature covers those bytes, so a store never
re-encodes one). The path is a key, never a file: letters, digits, dot, dash and underscore, so nothing can escape the row
space.

## Tokens

| What  | Where                                | Default                       |
| ----- | ------------------------------------ | ----------------------------- |
| Write | `cache.writeToken`, a `secret:ALIAS` | unset: every write is refused |
| Read  | `cache.readToken`, a `secret:ALIAS`  | unset: reads are open         |

Neither value ever appears in a response, a log line or an error: the route compares them and names the alias only.

A writer's key belongs to the installation, never to the owner. `secret:SERVER_OWNER` is the credential `mao serve` mints
for the owner and it carries `@ui` and `@admin`, so a machine that only fills the cache has no business holding it, and
this route never accepts it. With no `cache.writeToken` every `PUT` is refused (`500`) with the two commands that fix it:

```sh
mao secrets set CACHE_WRITE_TOKEN                          # paste or pipe a long random key: it stays on this machine
mao config set cache.writeToken 'secret:CACHE_WRITE_TOKEN'  # point the cache at it; a running mao serve re-reads it
```

## Operations

| Operation      | Kind     | What                                                      |
| -------------- | -------- | --------------------------------------------------------- |
| `cache.get`    | query    | One entry by key, or `null` for a miss.                   |
| `cache.put`    | mutation | Store one entry (a pass only: a failure is never stored). |
| `cache.delete` | mutation | Forget one entry whose verdict was proven wrong.          |
| `cache.stats`  | query    | Entries, characters, oldest and newest key, the bound.    |

## Trust does not change

The cache stores signed entries; it never decides a verdict. A writer signs with its own Ed25519 key
(`node tooling/cache/main.ts keygen --write`), the public half is enrolled by a commit to `tooling/cache/trusted-keys.json`,
and a reader in `--trust signed` mode accepts an entry only when a listed key signed exactly these bytes. A leaked write
token can fill the cache with garbage, but it cannot plant a green.

## Settings (`cache.*`, `plugins.builtin.cache.config`)

| Key                  | Default   | Meaning                                                               |
| -------------------- | --------- | --------------------------------------------------------------------- |
| `maxEntries`         | `20 000`  | Entries kept; the oldest is evicted past it.                          |
| `maxEntryCharacters` | `524 288` | Characters one entry may hold: a verdict and a log tail, no artifact. |
| `writeToken`         | none      | `secret:ALIAS` for `PUT`; unset refuses every write.                  |
| `readToken`          | none      | `secret:ALIAS` for `GET`/`HEAD`; unset leaves reads open.             |

## R2 instead of the coordinator

The Worker in `deploy/wrangler.cache.jsonc` (`deploy/src/cache-worker.ts`) serves the same API over an R2 bucket under a
`cache/` prefix, reading and writing with the same two tokens. Both answer the same shapes, and a client that works
against one works against the other.
