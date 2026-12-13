# CLI core split: a small core that loads the plugins a profile names

Owner, 2026-12-06: "we really have to think about how to split apps/cli so that it doesn't statically install every
plugin and rather just loads stuff from someone's profile/config." Research, the adopt/adapt/reject table, the measured
terminal-binding probe and the council answers: [docs/research/cli-core-split-2026-12-06.md](../../docs/research/cli-core-split-2026-12-06.md).
This plan continues [composition.md](composition.md) (chunks 1–5: distribution manifest, loader tables, `dist/forge.json`,
the libSQL pilot); it does not reopen what that plan decided. Status tags as in [plans/README.md](../README.md).

## Where we are (2026-12-06, `main@origin` `8a4ebc08`)

1. `apps/cli/package.json` declares 60 `@notrecode/*` packages; `packages/runtime/package.json` the rest of the universe.
   `packages/runtime/distribution.json` names 119 packages, a `core` list of 12 and the default profile (95 built-in ids).
2. `apps/cli/build.ts` makes one rolldown bundle (607 chunks, 12.3 MiB, `apps/cli/bench/forge-graph.md`) and
   `bun build --compile` per target; every plugin is inside every artifact. Lazy chunks keep boot cheap, so the cost is
   artifact size, install footprint and "every user gets all 119", not startup.
3. Installed third-party plugins already have the machinery a thin core needs: `plugins.install` source forms (npm, git,
   tarball, directory; marketplace D5), a content-addressed store with `plugins.lock.json` and sha256 integrity
   (`plugins/plugin-manager/src/store.ts`), and the plugin-API shim that hands a plugin file the host's own `effect`,
   `@notrecode/kernel`, `@notrecode/runtime`… (`packages/plugin-host/src/plugin-api.ts`, `globalThis.__notrecodePluginApi`).
4. Release binaries cannot open terminals: `@lydell/node-pty` is external and has no platform package beside a binary,
   and the research probe shows it hangs under Bun even when present. Bun's own PTY works.

## Decisions

| #   | Decision | Status |
| --- | -------- | ------ |
| S1  | **The core** is what boots, explains itself and installs the rest: kernel, host, transport, plugin-host, the runtime shell (boot, config, profiles, distribution reader, loader), cli-plugin and the hand-written commands (`--version`, `--help`, `setup`, `doctor`, `config`, `profiles`, `plugins`, `upgrade`, `lkg`, `serve`), and the storage driver the config store needs (`storage-sqlite`). Everything else is a plugin package the profile names. Today's `distribution.json` `core` (12 packages, including `agent-loop`, `processes`, `federation`, `tui`) is wider than this bootstrap: C1 writes the bootstrap allowlist and a transitive import guard (council r2). Golden rule 1 holds on every channel: with every non-core plugin missing, `notre` boots, `notre doctor` and `notre plugins` work, the MCP server, web palette and TUI list what is missing, a known command of a missing plugin names the one install command and a typo still gets its did-you-mean (the command metadata stays in the core). The release binary carries this bootstrap **plus** the offline set of S15 (threads, models, the agent loop and its core tools, terminal, config, the web shell); the bootstrap alone is what C1 proves boots. | `PREFERRED` |
| S2  | **A profile names plugins by id, source and range** (`plugins.<id>: { source: "notrecode:standard" \| "npm:…" \| "github:…" \| "workspace:", version: "^0.4" }`); the existing `plugins.lock.json` pins each to an exact version, resolved source and `sha256-` integrity. Ranges are resolved once, by an install, never by a boot (Deno's frozen lock, lazy.nvim's lock). The distribution's default profile becomes the first such document, with `source: "notrecode:standard"`. A project or thread selects among installed plugins as today (switches and settings per scope); installing stays per installation, so the load plan is keyed by the effective profile, not only the lock. | `PREFERRED` |
| S3  | **First-party packs**: each built-in builds to one ESM pack (Obsidian's `main.js` + manifest) whose bare imports of `effect`, `@notrecode/kernel`, `@notrecode/runtime` and every other plugin's contract subpath resolve through the host's plugin-API registry, so one process has one `effect`. The release publishes the packs as one platform-neutral `notrecode-standard-<version>.tar.zst` plus small native packs per target (the iroh carrier and libSQL addons; the terminal needs none after S8), listed in the signed `SHA256SUMS`. | `PREFERRED` |
| S4  | **Install, never at boot.** A boot reads the lock and a compiled load plan (lock + effective profile + host compatibility → one JSON keyed by their hash) and only `import()`s files already on disk; it never resolves a range or opens a socket. Installs happen on `notre setup`, `notre plugins add/enable`, `notre upgrade` and `notre plugins sync` (`--frozen` for CI), staged and switched atomically: the lock, the resolved closure, the load plan and the command index are one generation written beside the previous one and activated by one rename; the previous generation stays bootable for `plugins.revert` (golden rule 6). Two concurrent syncs serialise on a home lock. A command whose plugin is not installed fails with the command that installs it (rule 11), never a silent fetch. | `PREFERRED` |
| S5  | **Offline and first run.** `install.sh` downloads the binary and the standard pack by default (`--core-only` skips the pack); an air-gapped install copies both files. `notre` without a pack runs the core and says `notre plugins sync` once. After the first sync everything runs offline. The `notre assist` one-liner (`plugins/assist/src/invite.ts`) downloads only the executable today: it fetches the matching pack too before the release default changes (council r2). | `PREFERRED` |
| S6  | **Dev checkout**: no packs. The source run and the Node bundle keep resolving first-party plugins from `workspace:*` links (Vite/Zed dev extensions); the profile's `notrecode:standard` source maps to the workspace when the runtime runs from a checkout. `notre-update` (nixfiles devClis) keeps building the bundle in place. | `PREFERRED` |
| S7  | **Release binary (Bun)**: the binary carries the core and S15's offline set only and loads packs from `$NOTRECODE_HOME/plugins/` by absolute path (proven: a compiled Bun binary `import()`s a file on disk). The Node bundle used by the LKG gate and `notre-update` can stay fat until C5 lands. | `PREFERRED` |
| S8  | **Terminals in a release binary use Bun's PTY** (`Bun.spawn({ terminal })`, Bun ≥ 1.3.5), selected like `packages/storage/src/platform-sqlite.ts` selects `bun:sqlite`; the Node bundle keeps `@lydell/node-pty`. This replaces the earlier "ship the node-pty platform package next to the release binary", which the probe shows would load and then hang; council r2 agreed (Sol, Flash). Built as C0 (`vsqqklou`). | `DECIDED` (owner, 2026-12-06, below) |
| S9  | **Workers / Durable Objects** have no store: a deploy forges a static distribution from the same lock (the forge already writes per-command closures), so the same packs run there with host-only plugins (terminal, processes) reported unavailable. | `PREFERRED` |
| S10 | **Signatures**: first-party packs inherit the release's Ed25519 signature over `SHA256SUMS` (`tooling/release-sign`); third-party plugins keep integrity plus the optional did:key badge (marketplace D12). | `PREFERRED` |
| S11 | **Fat default or thin default?** Thin binary + signed standard pack beside it, fetched by the installer as a pair (council r2: both seats), versus fetching the pack during `notre setup`, versus keeping the standard set inside the binary (today). | `DECIDED` (owner, 2026-12-07): **no split**, the release stays one binary (reverses the 2026-12-06 "pack beside"; see Owner decisions 2026-12-07) |
| S13 | **Pack/core skew**: a pack carries the plugin-API version it was built against (`apiVersion` in its manifest) and the core refuses an incompatible pack before running any of it, with the sync command as the hint; an upgrade installs the binary and the matching pack as one generation (council r2, Flash). | `PREFERRED` |
| S14 | **Third-party code runs in-process** as today (trust prompt, optional isolation through `plugin-host` isolation); a pack signature proves origin, not safety. No new sandbox in this plan. | `PREFERRED` |
| S12 | **Measured targets** (to be measured, not claimed): binary size core-only vs today (⚠ today's per-target size is not recorded in the repo: measure with `node apps/cli/build.ts --targets darwin-arm64` on one named host), first measurement: `notre-bun-bytecode` without the web UI is 124 856 946 B (119 MiB) on darwin-arm64, Bun 1.4.2, 2026-12-06 (`apps/cli/artifacts/terminal-bun-binary.txt`); standard pack size, cold/warm start of `--version`, `--help`, `threads list` against the composition.md baseline (60 / 323 / 817 ms on cachyos) and the 50/200 ms budgets in plans/03, `notre setup` time with a local pack. Budget: startup no slower than today is a hard gate; sizes are a target, not a gate (owner S12 below; also answers composition acceptance 4's regression budget). | `DECIDED` (owner, 2026-12-06) |

## Chunks

Each chunk ships with failing-first tests; numbers before and after go in the change description.

| Chunk | What | Proof | State |
| ----- | ---- | ----- | ----- |
| C0 | Terminals in the release binary through Bun's PTY (S8), no new release asset; Bun leaves `@lydell/node-pty` external | `plugins/processes/test/pty-runtime.system.test.ts`: one session under `node` and one under `bun` (size at spawn, keys and a resize after spawn, both stdin and stdout a tty, exit 7, every byte before the exit); failed first under Bun (output after the keys lost). A compiled binary opened `processes start --terminal` and shut it down with no process left (`apps/cli/artifacts/terminal-bun-binary.txt`) | built (`vsqqklou`); Linux and Bun 1.4.5 unverified |
| C1 | Core boots with no non-core plugin installed: the bootstrap allowlist (S1) and its import guard, and a second list for S15's offline set that the binary carries; a distribution limited to it boots `--help`, `doctor`, `plugins list` on CLI, MCP, web and TUI, and a known command of a missing plugin names `notre plugins sync` | a forged core-only distribution in `tooling/composition/test/`, then the compiled core-only binary on a scratch home (C6) | CLI built 2026-12-07 (below); MCP, web and TUI unverified |

**C1 as built (2026-12-07).** `distribution.json` names `bootstrap` (S1: config, events-bus, mcp, plugin-manager,
storage-sqlite, toolchain for `doctor`) and `offline` (S15: threads, runs, models, agent-loop, tools-core, instructions,
memory, observability, inbox, processes, terminal, leftovers, web-app, web-auth, ui-kit); `packages/*` libraries and every
plugin's contract and registry subpaths (`contracts`, `settings`, `builtin`…) stay in the core, as S1's command metadata.
`tooling/composition/core-closure.ts` walks what `apps/cli/src/main.ts` can load and lists each static import of an
outside plugin's runtime code; `core-split.allow.json` freezes what each core still carries because of one (bootstrap 18
packages, binary 8: ai-accounts, checkpoints, drop, federation, relay, share-links, skills, triggers), and
`test/core-split.test.ts` fails on a new edge or a stale entry (1.2 s). A built-in whose package is not installed is left
out with its dependents (`BuiltinNotInstalled`, `packages/runtime/test/builtin-not-installed.test.ts`); the inbox's
`comments` and notification-kind imports are optional (`importIfInstalled`); a contributed command of a missing plugin says
it is not installed. `test/core-boot.system.test.ts` forges the binary set (rolldown, 3.5 s on emi) and boots `--help`,
`doctor`, `plugins list`, a typo and `budgets status` from a scratch directory with no `node_modules`; before the runtime
change every boot past `--help` died on `Cannot find package '@notrecode/relay'`, then `'@notrecode/comments'`. Left in C1: a
generated command of a missing plugin (`notre goals list`) still hints `notre plugins enable goals`; `plugins list` shows a
missing entry as "settings only", not "not installed"; `notre plugins sync` does not exist until C5, so the hint names a
build that ships the plugin; the bootstrap alone (S1 without S15) still needs 18 carried packages.
| C2 | Profile `plugins.<id>.source/version` (S2) decoded by `UserProfileFile`; `plugins.lock.json` entries for first-party sources; the distribution's default profile rewritten in that form | `packages/runtime/test/` profile decode cases (valid, missing source, bad range) | built 2026-12-07 (below) |

**C2 as built (2026-12-07).** A plugin entry (`plugins.builtin.<id>` and `plugins.installed.<id>`, in a profile and in
every config layer that shares the entry Schema) takes `source` (`notrecode:standard`, `npm:<package>`,
`github:<owner>/<repo>[#ref]`, `workspace:`) and `version` (an npm-style semver range); a range without a source is
refused, and so is anything else (`packages/runtime/test/profile-plugin-source.test.ts`, 5 cases, failed first). A boot
reads neither field: an install resolves them (C5). `plugins.lock.json` takes a `Standard` source (`{ package }`) next to
`Local`, `Git` and `Npm` (`plugins/plugin-manager/test/lock-standard.test.ts`); refreshing one on its own fails with the
installer as the hint, since the pack installs with the binary. The distribution's default profile names every built-in
`source: "notrecode:standard"` with no range: the standard pack's version is the binary's own (S13 installs them as one
generation), so a range there would be a second record of the same fact.

**Startup gate after C1 + C2 (2026-12-07, emi, load 10–19).** Node bundles of `main@origin` `9301c4c8` (before) and this
stack (after), `node apps/cli/build.ts --no-binaries`, `verification/bench/forge/f1-f5/measure-boot.ts --runs 30` alternating one run
of each: paired median deltas `--help` +4.6 ms, `status` +0.3 ms, `threads list` +3.4 ms, `config get` −7.0 ms on
380–1 980 ms walls, inside the noise; hyperfine `--version` 46.8 vs 46.2 ms. Not slower. Both bundles: 649 chunks.
| C3 | `REJECTED` (owner S11 = NO, 2026-12-07). Pack build: `tooling/composition/pack.ts` builds one built-in into a pack against the plugin-API registry; the registry grows a contract-module table generated from the `contracts` subpaths; packs carry `apiVersion` (S13) | two packs that share a real contract (one calls the other's operation) load in a runtime that bundles neither: one `effect` instance, Schema and service identity across them, an incompatible pack refused before activation, and the same locked pair through the Workers forge (S9) | rejected: the pack saves 14 % (C0b) and C1/C2 already give composability |
| C4 | `REJECTED` (owner S11 = NO, 2026-12-07). Load plan: the boot reads lock + distribution into a cached plan and imports packs by absolute path; missing pack → typed error with the install command | boot test on a scratch home with and without the pack; startup bench against the composition baseline | rejected: no pack to load (S11 = NO) |
| C5 | `REJECTED` (owner S11 = NO, 2026-12-07). `notre plugins sync [--frozen]`, `setup` and `upgrade` install the standard pack (staged, verified against `SHA256SUMS` + signature, one-generation switch, revert) | system test on a local release directory: concurrent syncs, an install interrupted after staging, revert to a bootable generation | rejected: no pack to sync (S11 = NO) |
| C6 | `REJECTED` (owner S11 = NO, 2026-12-07). Release: `build.ts --targets` emits a core-only binary and `notrecode-standard-<version>.tar.zst`; `release-cli.yml` and `install.sh` ship and fetch it; `apps/cli/package.json` drops the plugin dependencies the core no longer imports | release dry run on cachyos; `forge-graph.ts` before/after | rejected: the release stays one binary (S11 = NO) |
| C7 | Migrate `distribution.json`: `packages` becomes the standard pack's contents, `core` the binary's, `profile` the default profile in S2 form; `tooling/composition` checks follow | `tooling/composition/test/boundary.test.ts` | open |

Resume here (2026-12-07): C0 built (`vsqqklou`), C0b measured (the pack removes 14 %), owner S11 = NO: the release stays one binary and C3–C6 are rejected (row in [31-deferred](../31-deferred.md#composition-manifests-and-the-loader-tables)). C1 built for the CLI, C2 built. Open: the rest of C1 (MCP, web, TUI and the "not installed" wording, see C1 as built) and C7, whose "standard pack's contents" now means only the bootstrap/offline lists C1 wrote. Startup gate: [composability §3](composability.md#3-performance-gates-todays-numbers-are-the-floor).

## Council

Rounds: 2 (answers verbatim in the research doc). Claude Opus was not run as a separate seat: this agent is Opus 5.5 and wrote the draft.

| Seat | Round 1 (direction) | Round 2 (this plan) |
| --- | --- | --- |
| GPT Sol (`gpt-6.2-sol`, high) | 9/10 | 8/10 |
| DeepSeek Flash (`deepseek-v4.1-flash-free`) | 8/10 | 7.5/10 |

Agreed: thin core, install never at boot, C0 first. Disagreed in round 1 on S11 (Sol: fetch at setup; Flash: pack beside);
in round 2 both picked the pack beside the binary. Round-2 findings folded in: S1 bootstrap narrower than `core`, every
channel degrades (S1, C1), the one-generation switch (S4, C5), the assist one-liner (S5), the two-pack ABI pilot (C3), pack
skew (S13), in-process trust (S14). Left for C0's follow-up: the compiled-binary check on Linux and on the release's Bun 1.4.5.

## Open decisions for the owner (all answered 2026-12-06: S8, S11, S12, S15 below)

1. S8 — confirm Bun's PTY for release terminals (built as C0) instead of shipping `@lydell/node-pty` beside the binary (the
   probe shows the shipped binding loads and then hangs or loses output under Bun)?
2. S11 — thin binary + standard pack beside it (recommended), standard pack fetched at setup, or keep the standard set in
   the binary?
3. S12 — the regression budget: max core binary size, max `notre setup` time, and whether a pack install may run on first
   `notre` in a terminal (prompted) or only on explicit commands.
4. Which plugins beyond `distribution.json` `core` must work offline from the binary alone (e.g. `threads`, `agent-loop`,
   `models` for a first turn with no pack)?

## Owner decisions (2026-12-06)

| #   | Decision                                                                                                                                                                                                                  | Status    |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| S8  | Release-binary terminals use Bun's PTY (built in `vsqqklou`); node-pty is not shipped beside the binary.                                                                                                                  | `DECIDED` |
| S11 | Thin binary + signed standard pack beside it, installed as a pair.                                                                                                                                                       | `DECIDED` |
| S12 | Startup must be no slower than today (hard gate). Sizes: no fixed number; reduce as far as measurements allow (the lead's ≤ 60 MB core target is withdrawn, see S16; ≤ 30 s setup stays a target, not a gate).                                           | `DECIDED` |
| S15 | Offline from the binary alone: threads, models, the agent loop and its core tools (read/write/edit/shell, like pi's minimal toolset), terminal, config, the web shell. Anything else may come from the pack or on demand. | `DECIDED` |
| S11 | **No split** (owner, 2026-12-07, reverses the row above): the release stays one binary. C0b measured that a separate standard pack removes only 14 % of the release (22.2 MiB of 159.4), and C1 (bootstrap and offline lists, a missing built-in is left out) and C2 (a profile names each plugin's source and range) already give the composability the split was for. C3–C6 are `REJECTED`. | `DECIDED` |
| S16 | **Measure before building packs** (lead's second pass, 2026-12-06). An empty `bun build --compile` binary is 62 226 930 B on this Mac (Bun 1.4.2, measured), so the Bun runtime is half of today's 124 856 946 B: no split goes below 62 MB and the earlier "≤ 60 MB core" was never reachable. Where the other ~62.6 MB go (minified JS, its bytecode, embedded `ui/` assets, native addons) is ⚠ unmeasured. C0b records it. C1, C2 and C4 (bootstrap allowlist, a profile names its plugins, the load plan) do not wait: they are what "loads what the profile names" means. C3, C5 and C6 (pack build, sync, release split) start once C0b shows what the standard pack removes; if that is under a quarter of the binary, S11 goes back to the owner with the numbers before the pack machinery is built. | `DECIDED` (lead; the owner may reverse) |

| Chunk | What | Proof | State |
| ----- | ---- | ----- | ----- |
| C0b | Size breakdown of the release binary on one named host: empty Bun binary, core-only (S1 + S15), today's full set, each with and without `--bytecode`, with and without the embedded `ui/` folders, plus startup with and without `--bytecode` | `apps/cli/bench/binary-size.ts` (+ `serve-ready.sh`, hyperfine), numbers in [binary-size.md](../../apps/cli/bench/binary-size.md) | measured 2026-12-07 on emi, Bun 1.4.5 (C0b numbers below) |

**C0b numbers** (emi, Bun 1.4.5, darwin-arm64 cross-compiled; linux-x64 in [binary-size.md](../../apps/cli/bench/binary-size.md)), MiB:

| binary | plain | `--bytecode` |
| --- | ---: | ---: |
| empty Bun | 85.0 | 85.0 |
| full, ui (today's release is full · ui · bytecode) | 105.3 | 159.4 |
| full, no ui | 98.1 | 144.5 |
| core-only S1 + S15, ui | 100.7 | 137.2 |
| core-only, no ui | 93.9 | 123.4 |

1. The standard pack takes 22.2 MiB out of the release (14 %; 4.6 MiB, 4 %, without bytecode): under S16's quarter, so S11 goes back to the owner before C3, C5 and C6.
2. `--bytecode` is +54.1 MiB, 2.6× the 20.4 MiB of JS, and the embedded UI +7.2 MiB plain / +14.9 MiB with bytecode.
3. Dropping bytecode is not an option: on emi `--version` is 46.5 vs 471.5 ms warm and 32.7 vs 328.7 ms cold, `--help` 119.7 vs 609.9 ms, `serve` to ready 663 vs 1 547 ms (hyperfine, bytecode first).
4. Bun 1.4.5's darwin-arm64 runtime is 85.0 MiB, 26.9 MiB more than the 62.2 MB S16 measured with Bun 1.4.2.
