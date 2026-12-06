# Landing checklist

One landing, one pass of this list. Focused checks while working; the full set once, before the push. Never push without
authorization.

## 1. Workspaces and history

1. `jj status` and `jj log -r 'conflicts()'` in every workspace the landing touches.
2. The executor left its working copy described with its conventional commit title and its "why".
3. No revision another workspace holds as `@` is rewritten.
4. After every `jj new`, `jj edit` or rebase that moves the landing working copy, confirm the checkout happened (`jj st`
   shows no changes and no error) before editing or describing. A checkout that fails (for example a busy git
   `index.lock` in a colocated repo) leaves the old tree on disk, and the next snapshot silently records it as a revert of
   everything in between. Before pushing, `jj diff -r @ --stat` must show only the files you meant to change.
5. The landing is one logical change per revision; generated files were regenerated from their source, never merged by
   hand.

## 2. Integrate a parallel batch

1. One integrator, after every chunk reports. Never each executor merging its own copy of a shared file.
2. Shared file touched by two chunks: keep both sides when the hunks are independent, regenerate when the file is
   generated, and resolve only real edits.
3. Re-run the checks below once on the integrated tree; a chunk that passed alone proves nothing about the merged result.

## 3. The full check set

Run each from the repo root and require exit 0:

1. `node --run typecheck`
2. `node --run lint` (oxlint, warning ratchet, cycles, knip caps)
3. `node --run fmt:check`
4. `node --run docs:build` then `node --run docs:check`
5. `node --run sdk:gen -- --check` (generated SDK is in sync)
6. `node --run map -- --fix` then `node --run map -- --check` (the feature map still lists every operation; `--fix`
   rewrites its registry columns, so a conflicted map is regenerated and never merged)
7. `node --run features:check` (each plugin's `features.json` matches the files it names)
8. Focused tests for every changed area: `pnpm exec vitest run <changed paths>`, the feature's system test, and the
   batch's unit set once.

## 4. Landing conditions that are easy to miss

1. Every new operation has a feature-map row and its evidence, or an explicit `none`.
2. Every new user-facing capability is exposed on every channel (agent tool, MCP, CLI, palette).
3. A change to config, plugins or the CLI also runs `apps/cli/test/remote-*.test.ts` and
   `apps/cli/test/render-parity.test.ts`: the render baselines drift on main within the hour otherwise.
4. A lint cap was never raised to pass; no helper commit edits a size budget: the landing script
   ([tooling/land-line](../../../../tooling/land-line/README.md)) sets each from the integrated build, with its measured
   numbers in a `Budget-Raise:` trailer.
5. The lander's verdict came in under 3 minutes (`gate …` in the VERDICT line). A slower one names its step; a
   selection the record refused (`FULL on cachyos`) is the exception, not the rule. A new test that reads the tree
   (a glob, a scan of every manifest, a build) is added to `plugins/project-checks/src/tree-guards.ts`.
6. The diff has no `as unknown as`, no `@ts-`, no `.skip(`, no `TODO`, no decorative `oxlint-disable` without a reason.
7. No red end-to-end test in the landed area, and no security boundary shipped with its e2e test parked as debt.

## 5. Release

1. Never push without authorization; say exactly what will be pushed and where.
2. After the push, record what landed in the wave's queue or plan, with the commit ids.
3. Update the chunk's row in the roadmap at `plans/work/README.md#roadmap-agreed-work-not-yet-done` in the same push:
   its state, and remove the row when the whole item is done.
4. Mark the landed slice in its own plan in the same push: the slice row's state (built, change id) and the plan's
   "Resume here" line.
5. Lander test selection can skip a red it should have run (a test reached through a generated table, not an import):
   the batch's unit set runs once on the integrated tree whatever the selection picked.
