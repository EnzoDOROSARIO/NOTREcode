> Status (2026-11-29): **Candidate, not approved.** Two chunks from the devlanes-run survey ([plans/15 § devlanes-run](../../plans/15-inspiration.md#devlanes-run--lanes-boxes-and-a-self-hosted-iroh-relay-2026-11-29)): rows DV4 and DV1–DV3. Nothing is a decision until the owner takes a chunk.

# Plan: devlanes — lane-safe ports, and a relay we can host

Base `main@origin` at the 2026-11-29 branch tip. Read AGENTS.md + PRINCIPLES.md first. `node --run <script>` (arguments after `--`), never `pnpm run`. Default test timeout 2 s; no fixed sleeps, no mocks.

## 1. Ranking

| #   | Chunk                                                               | Idea    | Why this rank                                                                                                                                     | Own files                                                                                    |
| --- | ------------------------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| 1   | A workspace slot never lands on a port a browser refuses            | DV4     | Two pure functions, no process, and the bug is real today: `base + slot` can hit a Chrome-blocked port or pass 65535. Proof is one unit test.     | `plugins/workspace-jj/src/recipe.ts`, `plugins/workspace-jj/test/recipe.test.ts`              |
| 2   | A self-hosted iroh relay: recipe, config-key guard, tuned limits     | DV1–DV3 | Turns the only escape from n0's relays (`iroh.relays: []`, no hole punching) into a documented config source. Docs plus one guard test.            | `plugins/carrier-iroh/relay/` (new), `plugins/carrier-iroh/README.md`, `plugins/carrier-iroh/test/` |

## 2. Chunk 1 — a workspace slot never lands on a browser-refused port

**Seam.** `plugins/workspace-jj/src/recipe.ts:100-110`: `nextSlot` takes the lowest slot no other workspace of the project holds, and `resolvedPorts` maps each declared base port to `base + slot`. Two ways that is wrong for a dev server a browser opens:

1. Chrome and Firefox block a fixed set of ports (`ERR_UNSAFE_PORT`: 6000, 6665–6669, 10080, 4190, 5060, …). A recipe declaring `app: 6000` is unusable in slot 0 and useful in slot 1, so the *first* workspace of a project fails while the second works.
2. `base + slot` can pass 65535 with no check at all; a recipe declaring `app: 65530` yields 65532 at slot 2 and 65536 at slot 6.

devlanes solves both in one place: offsets are project-wide and never renumbered, blocks are allocated around `is_restricted` (the union of the Chrome and Firefox lists), and a conflict is refused rather than silently moved (`crates/core/src/ports.rs`, [`devlanes`](https://github.com/devlanes-run/devlanes)).

**Change.** Keep `nextSlot`'s contract (lowest free slot, freed on remove) and make it skip a slot whose resolution would refuse: it takes the declared ports as an argument and returns the lowest slot that is both free and clean. `resolvedPorts` refuses a port above 65535 or inside the restricted set with `WorkspaceRecipeInvalid`, naming the port, the slot tried and the recipe key — never a silently different port. Both are `WorkspaceRecipes` members, so `create` and the `workspaces.recipe` preview stay one implementation. The restricted-port list is one exported constant with the two upstream sources in its doc comment.

**Failing-first check.** `plugins/workspace-jj/test/recipe.test.ts`, two cases that fail today:

1. `WorkspaceRecipes.nextSlot([], { app: 6000 })` returns `1`, not `0`; and with `[1]` taken it returns `2`.
2. `WorkspaceRecipes.resolvedPorts({ app: 65535 }, 1)` fails with `WorkspaceRecipeInvalid` whose message names `app`, `65536` and the slot.

Plus one case pinning what must not regress: `nextSlot([0, 2], { app: 3000 })` still returns `1`, and `resolvedPorts({ app: 3000, api: 4100 }, 2)` is still `{ app: 3002, api: 4102 }`.

**Not in this chunk.** Block allocation of a range (devlanes' `ceil(needed * 1.5)`), which only matters once a workspace owns more than a dozen ports; and any hostname or proxy routing (DV5, rejected).

## 3. Chunk 2 — a self-hosted iroh relay

**Seam.** `@maocode/carrier-iroh` reads `IrohOptions.relays`: `n0` (the default third-party relays), `[]` (relays off, direct paths and LAN only) or a list of URLs (`plugins/carrier-iroh/src/config.ts`). It is off by default *because* n0 is a third party, so the option today is "trust n0" or "no hole punching". The devlanes relay repo is the worked recipe for the third answer: run it yourself ([`relay`](https://github.com/devlanes-run/relay)).

**Change.** Three parts, all documentation plus one guard:

1. `plugins/carrier-iroh/relay/` — `compose.yaml` (pinned image `n0computer/iroh-relay:v1.5.0@sha256:…`, UID 65532, `cap_drop: [ALL]`, `read_only`, tmpfs, host networking because Docker's userland proxy rewrites the IPv6 source that QAD reports) and `config.toml` (TLS, `quic_bind_addr = "[::]:7842"`, `[limits.client.rx]` at 16384 B/s with a 65536 B burst), each adapted, with the source URL and revision in a header comment.
2. `plugins/carrier-iroh/relay/keys.json` — the config keys the pinned relay version accepts, keyed by dotted path, plus the same file per version when the pin moves (devlanes' `scripts/relay_config.py` shape).
3. `plugins/carrier-iroh/README.md` — a "Host the relay yourself" section: `docker compose up --detach --wait`, `curl -fsS https://<name>/healthz`, then `mao config set carrier-iroh.relays '["https://<name>"]'`, and the note that an endpoint and a relay of different versions agree on a relay protocol version when the connection opens.

**Failing-first check.** `plugins/carrier-iroh/test/relay-config.test.ts` parses `relay/config.toml` with the Effect TOML-free path already used in tests (or `Schema` over a decoded object) and fails for any dotted key missing from `relay/keys.json`; a second case plants a misspelled key (`tls.cert_dri`) in a fixture and asserts the failure names the dotted path. Today no such file exists, so the test fails on the missing fixture.

**Risks.** The recipe is only as good as the pinned version: bumping the image means re-reading `iroh-relay/src/main.rs` at the new tag and updating `keys.json`, which the README says out loud. The rate limit is tuned for hole punching and will throttle a relay carrying real traffic — fine, because the relay is a rendezvous and never a transport.

**Open decisions.**

1. Ship chunk 1 alone (small, fixes a live bug) or with chunk 2 as one landing?
2. Is a self-hosted relay worth documenting before anyone asks to host one, or does `iroh.relays: []` stay the only answer until then?
