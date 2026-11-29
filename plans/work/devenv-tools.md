# Developer toolchain of the machines maocode runs on

**Status: `CANDIDATE`** (chunk 1 landed in this revision). Owner question, 2026-11-30: the fleet hit an old git — 2.43 on a
Linux host, which lacks `git cherry-pick --empty=drop` — so should maocode manage the developer toolchain (git, jj, node,
pnpm, the agent CLIs) of the machines it runs on, the way a devenv plugin would?

Short answer: **report always, upgrade only on request, through the machine's own package manager.** A harness that
cannot see the floor a machine must meet cannot say why a turn died on `--empty=drop`; a harness that installs binaries
on hosts it does not administer is a liability. Both halves are already in the codebase; what is missing is a manifest.

## What exists today (evidence, 2026-11-30)

| Place | What it does | Gap for this question |
| --- | --- | --- |
| `plugins/ai-accounts` (`harness.versions`, `harness.updatePlan/updateNow/update`) | Probes each agent CLI's own `--version`, parses the banner, infers the install owner (`npm`, `brew`, `nix`, `binary`, `manual`) from the resolved real path, plans an update as exact argv (no shell) and proves it by re-reading | Only the seven agent CLIs (`version-inventory.ts:40-70`); nothing for git, jj, node or pnpm |
| `plugins/ai-accounts` (`harness.fleetPlan`, `harness.fleetUpdate`) + `plugins/fleet` | S16: each enrolled machine runs **its own** preview and installer after its owner issues an expiring grant; the coordinator ships no credential and runs no installer elsewhere; every dispatch leaves a durable receipt, so a lost answer is `unknown-outcome` and never replayed (`maintenance-contract.ts:268-290`, `maintenance.ts:341-349`) | The topology is right and reusable; it drives harness CLIs only |
| `harness-update-schema.ts:20` | `manager: NullOr(Literals(['npm']))` | A Nix- or distro-owned git/jj/node can only ever be `manual`: the schema cannot express "upgrade it with what installed it" |
| `packages/runtime` (`installation.doctor`) | Eleven built-in checks (home, database, config, plugins, trust, lkg, accounts, model, health, disk, **tools**); other plugins append findings with a `finalize` contribution (`plugins/secret-stores/src/plugin.ts:354-371`) | No toolchain check before chunk 1 (this revision) |
| Requirement declarations | `.node-version` = 24.11.1; `package.json` `engines.node` `>=24.11.0`, `packageManager` `pnpm@12.23.0`; jj 0.46.0 exists **only** as `JJ_VERSION` inside `.github/workflows/ci.yml:221` | Nothing at runtime reads any of them; there is no `minimumVersion`/`minVersion` anywhere in the repo (grep: 0 hits) |
| `deploy/install/install.sh` | Assumes `curl` and a sha256 tool and nothing else; verifies `SHA256SUMS` before executing (`:130-177`) | The one-liner path never checks node, pnpm or git |
| `deploy/scripts/vps-deploy.sh:2`, `deploy/ci-runner/install.sh:17` | Say "Needs Node >= 24.11 and pnpm" / "install Git, Node 24, Python 3"; CI presence-checks them | A version is assumed, never asserted |
| `plugins/fleet` worker row | `tools: Schema.Array(Schema.String)`, defaulted to `['node']`, taken from a `--tools` flag (`fleet/src/contracts.ts:129`, `worker-main.ts:86`) | A worker's advertised toolchain is unverified free text: nothing checks the `jj` it claims exists or is recent |

## Prior art, and what we take from it

1. **Nix flakes / devenv.sh / direnv** pin the whole closure (`flake.nix` + `flake.lock` nar hashes) and activate per
   directory. dshfiles is the working example in this family: its flake builds the CLI with `fetchPnpmDeps`, puts jj,
   `secret` and direnv in the devShell, and keeps Node on fnm + `.node-version` because "DSH must run on the official
   Node build; Nix's Node build is not compatible with its native loader" (`~/dev/dshfiles/flake.nix:80-98`,
   `README.md:168-169`). Cost: the bootstrap is `sh <(curl -L https://nixos.org/nix/install) --daemon`
   (<https://nix.dev/manual/nix/latest/installation>), and a pruned PATH silently took jj and secret with it.
   → **Adapt as one supported owner, never the only one**; read the pin, do not reinstall Nix.
2. **mise / asdf** declare per-project versions (`mise.toml` `[tools]`, `.tool-versions`) and materialize them with one
   install command (<https://mise.jdx.dev/dev-tools/>, <https://github.com/asdf-vm/asdf>). Both are themselves installed
   by a pipe (`curl -fsSL https://mise.run | sh`, <https://mise.jdx.dev/installing-mise.html>).
   → **Adopt the data shape** (tool → version request), **reject the installer**.
3. **Dev Containers features** pull an OCI artifact and run its `install.sh` *inside a container the tooling owns*
   (<https://containers.dev/implementors/features-distribution/>); GitHub Actions resolves versions from
   `.node-version` and `packageManager` (<https://github.com/actions/setup-node>,
   <https://github.com/pnpm/action-setup>). → **Adopt manifest-driven resolution** (no network at check time),
   **reject running a stranger's `install.sh`** on a user's laptop, and reject CI-only proof: one OS is not the fleet.
4. **Claude Code** states a floor and leaves the upgrade to the user — "Git: optional. If git is installed, `claude
   plugin eval` requires 2.31 or later" (<https://code.claude.com/docs/en/setup>) — while **Codex CLI** and
   **opencode** pin their own build and never touch the developer's git/node
   (<https://github.com/openai/codex>, <https://opencode.ai/docs/>). → **Adopt floor + one next step**; that is the
   whole product for a local host, and it is not enough for an enrolled machine.
5. **Cloudflare Workers** have no shell: Node APIs there are polyfills, not processes
   (<https://developers.cloudflare.com/workers/runtime-apis/nodejs/>). → **The check must degrade to `skipped`** where
   there is no process service, and the toolchain there is baked into the image or absent.
6. **Git 2.45** is where `git cherry-pick --empty` (and `--empty` in `git am`) landed
   (<https://github.com/git/git/blob/master/Documentation/RelNotes/2.45.0.adoc>). That is the floor the fleet's 2.43 host
   was under, and the reason `git` appears in the manifest with that number.

## Design (CANDIDATE)

**Chunk 1, landed — the manifest and the finding.** `packages/runtime/src/toolchain.ts` holds one typed manifest,
`toolchainRequirements`: tool, `minimum`, `why` (what breaks below it, in the user's terms), `upgrade` (how a package
manager raises it), `required`. `readToolchain` probes each tool with its own `--version` (never a shell), parses the
first `major.minor.patch`, and compares numerically; `toolchainFinding` turns the rows into one `tools` finding —
`ok` when every tool that matters meets its floor, `fail` when a required one is missing or old, `warn` for an optional
one (a missing optional tool is named, not counted as a problem), and `skipped` on a host with no process service. The
`doctor` plugin appends it as its eleventh built-in check. `hint` always carries that tool's `why` and `upgrade`, so no
version warning is a dead end.

Floors, and why each is the number it is: node `24.11.0` (`engines.node`; Node 24 runs `.ts` and `node --run`), pnpm
`12.23.0` (`packageManager`; pnpm 12's `catalog:`, `verifyDepsBeforeRun`), git `2.45.0` (above), jj `0.46.0` (the
release the workspace plugin's `rebase -s/-d`, `workspace add` and `file list` are driven against). A test fails when the
manifest drifts from `package.json`, so there is one place to raise a floor.

**Chunk 2 — a requirement a project can raise.** `.maocode/toolchain.json` in a project names extra tools and higher
floors (a repo that needs git 2.48 or Python), merged over the build's manifest; `devenv.requirements` (query) returns
the effective rows so a human, an agent and the doctor read the same table. Portable config, no new channel.

**Chunk 3 — the upgrade action, off by default.** `devenv.plan` / `devenv.upgrade` reuses the `harness.*` envelope
rather than a new one: a plan of exact argv per tool resolved from `installOwner` (fnm/corepack for node and pnpm, brew or
the distro's package manager for git, Nix when `/nix/store` owns it), an explicit `confirm: true`, and success proven by
re-reading the version, never by an exit code. Manager support extends `manager` from `['npm']` to
`['npm','corepack','brew','nix','apt','dnf','pacman','manual']`; unsupported owners stay `manual` with the command to run.
Off by default, per tool and per installation; never a script piped into a shell; nothing runs on a host that has not
enrolled **and** granted this installation.

**Chunk 4 — fleet parity.** `harness.fleetUpdate` gains the toolchain rows: each enrolled machine previews its own plan,
its owner grants it, it upgrades itself through its own manager and records a durable receipt. The worker's advertised
`tools` list is replaced by the probed rows, so a worker that claims `jj` can be asked which `jj`.

**Chunk 5 — CI and install read the same manifest.** `.github/workflows/ci.yml`'s `JJ_VERSION` and the presence checks in
`deploy/ci-runner/install.sh` come from the manifest, so a floor raised in one place is raised everywhere.

## Decision test (PRINCIPLES.md)

| Question | Answer |
| --- | --- |
| 1. Replaced without modifying consumers | Yes: the manifest is data, and the finding is contributed to `installation.doctor` — a `devenv` plugin can own the whole thing without the doctor changing |
| 2. Extended without forking | Yes: a project adds rows (chunk 2), a plugin appends tools, a manager is a row's `upgrade` value |
| 3. Same contract on every channel | `tools` reaches CLI (`mao doctor`), MCP and web from the one `installation.doctor` declaration; `devenv.requirements` (chunk 2) is a query every channel generates |
| 4. Local without infrastructure | Yes: four `--version` calls, no network, no daemon |
| 5. Distributed and federated | Yes by construction: the machine that upgrades is the machine that is granted (chunk 4), not the coordinator |
| 6. Recovers safely | Reads are idempotent; an upgrade proves itself by re-reading and leaves `manual` when it does not know the owner |
| 7. Shareable and permissioned | The manifest is portable config; an upgrade needs an explicit grant naming the coordinator |
| 8. Inspectable and proven | `mao doctor` and its `--json`, plus a failing-first test per row; every claim here names a file or a URL |
| 9. Costs nothing when unused | One spawn per tool on an explicit doctor run; nothing at boot, nothing in a thin CLI client, `skipped` where there is no shell |
| 10. Solves a real problem | The fleet lost a landing to a 2.43 host; nothing in the repo could have said so |
| 11. Avoidable debt | The floor is declared once, in the same shape mise/`.tool-versions` readers already understand, instead of a CI literal |
| 12. First-timer succeeds on instinct | A warning names the tool, the version found, the version needed, why, and the exact upgrade command |

## Chunks

| Chunk | Work | State |
| --- | --- | --- |
| 1 | Manifest + `tools` doctor check + failing-first test | **Landed** (this revision) |
| 2 | `.maocode/toolchain.json`, `devenv.requirements` | Not started |
| 3 | `devenv.plan` / `devenv.upgrade`, managers beyond npm, off by default | Not started |
| 4 | Fleet dispatch of toolchain rows, worker rows from the probe | Not started |
| 5 | CI and install scripts read the manifest | Not started |

## Open questions

1. Does chunk 3 belong in `plugins/ai-accounts` (which already owns `installOwner` and the update envelope) or in a new
   `plugins/devenv`? Leaning `devenv`, with the envelope imported as a contract, because "agent CLIs" and "your git" have
   different blast radii.
2. Should a below-floor **optional** tool raise `worst` to `warn` on an installation that never uses it? Today it does;
   if it proves noisy, the row's `required: false` can also mean "quiet".
3. The jj floor would be better read from the release CI installs, not typed twice — chunk 5 fixes that direction.

## Verification (chunk 1)

- `pnpm exec vitest run packages/runtime/test/toolchain.test.ts` — red first (`Cannot find module '../src/toolchain.ts'`),
  green with the manifest and the probe (9 tests); the behavioral red came next, `installation.doctor` answering
  `… 'health', 'disk', 'secrets', 'inhibitor'` with no `tools`, green once the doctor plugin appended the check.
- `pnpm exec vitest run packages/runtime/test/doctor.test.ts apps/cli/test/doctor.test.ts` — green, including the CLI's
  generated `mao doctor`; `apps/cli/artifacts/doctor.txt` now carries the `tools` line.
- `node --run typecheck`, `node --run lint`, `node --run fmt:check`, `node --run regen -- --check`,
  `node --run features:check` — green.
- Landing on today's `main`, on a Linux host whose git is **2.43.0** (below the floor), found two holes in these tests: the
  one-manifest, probe-this-machine and skip-without-a-spawner tests returned an `Effect` from vitest's plain `it`, so they
  never ran; and both live assertions read `node` out of a summary that, below a floor, names only the residue tools. They
  are `it.effect` now and assert what any host can be held to — the version it read, that every tool it names in the
  summary is in the hint, and that a host below a floor is named with that floor. Red first (`expected 'git 2.43.0 is below
  2.45.0' to include 'node'`), green after; the summary and hint the check answers here are unchanged.
- Unverified here: a recording refreshed on macOS (this host is Linux, so a full refresh rewrote the darwin-specific
  secrets and inhibitor lines and was kept out of the change), and no host has run a below-floor tool through the
  doctor CLI end to end — that path is covered by the finding's own unit tests.
