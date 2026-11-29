# dogfood L24: a marketplace in a repository subdirectory (2026-11-29)

A dogfood session on the Mistral Vibe runtime in this worktree. The task: prove that a Claude Code marketplace whose
entry points at a folder inside a git repository (`git-subdir`) previews as the version and contributions a person
expects, offline, from a repository built inside the test. Both dogfood findings turned out to be product bugs, and the
order's `Own:` list was wide enough to fix them, so they landed with the test.

**Task.** Ledger P5 (a): a temp git repo holding `.claude-plugin/marketplace.json` with a `git-subdir` entry;
`packs.preview { source, plugin }` resolves the expected version and contributions.

**What landed.** `plugins/plugin-manager/test/marketplace-subdir.system.test.ts` (new, one `it.live`): writes a
repository at `<scratch>/sources/market-repo` with the marketplace at its root and the plugin below `packs/review-kit`
(a command, an agent, a skill and an MCP server whose command runs `${CLAUDE_PLUGIN_ROOT}/scripts/lint.sh`), commits it
on `main`, then previews `{ source: <repository>, plugin: 'review-kit' }` on a fresh home. It asserts `origin`
`claude-code`, `pack` `review-kit`, `version` `2.1.0` (the version the marketplace entry names, not the `1.2.0` in
`plugin.json`), the source description naming the repository at the ref and the subdirectory, and the items the mapped
parts produce (`add files review-kit`, `change plugin prompt-stash`, `add mcp linter`, `add agent reviewer`,
`add skill changelog`, `add prompt /review — Review the current diff`). A second home previews the same source to the
same items, so the read is repeatable and writes nothing.

Two fixes in `plugins/plugin-manager/src/`:

1. `pack-engine.ts` `fetchRoot`: the per-fetch stage directory (`<stage>/fetch-<random>`) is created before
   `Sources.fetchSource` runs. `git clone` runs with that directory as its cwd, and nothing created it, so every pack
   source that has to be fetched — a git URL, an npm spec, a marketplace entry with a git/npm source — failed with
   `git could not run: NotFound: FileSystem.access (…/fetch-…)`. Red before the fix, green after.
2. `claude-code.ts` + `pack-engine.ts`: a marketplace entry's `version` wins over the one in `.claude-plugin/plugin.json`
   (the market is where a person picks a version). `readClaudePlugin` takes an optional `version` and uses it for the
   pack document and its `origin`; `fromSource` passes `entry.version` for both a folder entry and a fetched one. Red
   before the fix (`expected '1.2.0' to equal '2.1.0'`), green after.

**Checks.** `pnpm exec vitest run plugins/plugin-manager/test/marketplace-subdir.system.test.ts
plugins/plugin-manager/test/git.system.test.ts` → 2 passed; `node --run typecheck`, `node --run lint`,
`node --run fmt:check`, `node --run regen -- --check`, `node --run features:check` → current (the features gate prints
its pre-existing `workspace-jj` evidence warnings, none about a plugin-manager feature).

**What is still unproven.** `plugins/plugin-manager/test/packs.test.ts` fails on this base, before and independently of
this change: `mcp.servers.add failed: the plugins could not be reloaded: contributions target unknown operation
tools.exposed`. The `tools.exposed` operation is provided by work on open branches, not by `main@origin` here, so the
packs tests that install an MCP server cannot boot their profile. Nothing in this change can produce that message (it
touches neither the mcp plugin nor the operations it boots). Finding 1.

| #  | Friction                                                                                                                                                                                                                          | Severity | Evidence                                                                    | Cheapest fix, and the seam                                                                                                                                                                        |
| -- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1  | `plugins/plugin-manager/test/packs.test.ts` is red on `main@origin` (2 of 6): `packs.preview`/`packs.install` of a Claude Code plugin that carries an MCP server cannot boot, because `tools.exposed` is not registered in the profile the test builds | High     | `plugins/mcp/src/plugin.ts:166`, run of `packs.test.ts` on the unchanged base | Add the base `tools.exposed` operation (or the plugin that owns it) to `managerBuiltins` in `plugins/plugin-manager/test/harness.ts`, or land the branch that defines it. Seam: the test harness profile.                                                                        |
| 2  | A pack source that has to be fetched at all could not be previewed: `fetchRoot` handed `git`/`npm` a cwd it never created. No pack test used a git source, so the hole survived; `plugins/plugin-manager/README.md:215` said so | High     | `plugins/plugin-manager/src/pack-engine.ts:396` (fixed here)                | Fixed: `fs.makeDirectory(stage, { recursive: true })`. The README row 6 of that file can now drop the "not tested end to end" claim for a marketplace entry.                                      |
| 3  | A marketplace entry's `version` was ignored: the plan showed the version inside `plugin.json`, and an entry that names a version (how a market pins one, and the only version a plugin.json-less plugin has) showed `null`           | Medium   | `plugins/plugin-manager/src/claude-code.ts:449` (fixed here)                | Fixed: `readClaudePlugin` takes the entry's `version`. Worth stating in the plugin-manager README's Claude Code paragraph, which is outside this order's `Own:` list.                            |
| 4  | The plan does not say which commit it read for a fetched source: `sources.describeSource` prints `url#ref (path)`, and `fetchSource` returns the commit beside it, unused by `fromSource`                            | Low      | `plugins/plugin-manager/src/sources.ts:101`, `pack-engine.ts:399`           | Fold `resolved.commit` into the description a plan shows ("… #main @ 8f99dfd"), so a person can tell two runs of a moving branch apart. Seam: `fetchRoot`'s `describe`.                       |
| 5  | The order says "vibe-linux"; the workspace is on macOS (m1). Everything here is Node, git and the kernel, so nothing about the claim is host-specific, but the named host was not used.                                          | Low      | this session                                                                 | Nothing to fix in the product; name the host in the order only when the claim depends on it.                                                                                                    |

**Fit.** The task suited the agent well: the fixture is a real repository with a real marketplace, the seam
(`packs.preview` on a source) is an operation, and both bugs were in the read path the test exercises, so red came before
green twice without touching anything outside `Own:`.
