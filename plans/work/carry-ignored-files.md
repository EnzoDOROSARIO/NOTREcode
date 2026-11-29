# Carrying selected ignored files into a new workspace

Row S7. A project chooses which of its ignored files a new thread workspace starts with, and `.env*` plus key material
never ride along unless the recipe says so explicitly.

## What already exists (checked 2026-11-29 on `main@cc4cfd87`)

1. The per-project glob option S7 asks for is already there, as the recipe's `copy` key
   ([`plugins/workspace-jj/src/recipe.ts`](../../plugins/workspace-jj/src/recipe.ts)): a Schema array of globs, default
   empty, read from `.maocode/workspace.json` and `.worktreeinclude`, matched against the project root with only
   untracked matches copied, 1,000 files at most, previewed by `workspaces.recipe` before creation.
2. Today's copy-safety change (`4beb1057`) refuses a copy plan built on a tracked-file listing the VCS bound cut short,
   so a tracked file can no longer be overwritten by its own untracked-looking name.
3. **What is missing is the second half of S7:** the hard deny-list, and the explicit flag that lifts it. `copy:
   ['.env']` copies `.env` today, with nothing withheld and nothing said, and [VISION.md](../../VISION.md) §5.5 records
   "a copied `.env`" as the shipped behavior. So the deny-list is not only unbuilt, it contradicts a documented
   feature line.

## Decisions

| #   | Item                                                                                                    | Status  | Why                                                                                                                                                                                                                                                                                                                   |
| --- | ------------------------------------------------------------------------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Keep one option, not two: `copy` is the glob list, and no second "carry" key is added                    | DECIDED | A second list would be a parallel concept for the same fact (coherence filter 1). S7's "Schema option listing glob patterns per project, default empty" is `copy`, already shipped.                                                                                                                                     |
| 2   | A matched secret is withheld and reported, not refused and not copied silently                          | DECIDED | Refusing would break every project whose `.worktreeinclude` names `.env` (Claude Code's own example) at create time; withholding silently would be a dead end (golden rule 11). The preview and the recorded recipe list what was withheld and the one key that lifts the deny. |
| 3   | The deny-list is code, and the only way past it is an explicit `allowSecrets: true` in the recipe        | DECIDED | An option that the deny-list could be widened around is not a deny-list. `allowSecrets` has no default: absent is "withhold", and the recipe file is trusted project configuration (execution rule 13).                                                                                                                 |
| 4   | Templates of a `.env` are not secrets and stay copyable                                                 | DECIDED | `.env.example`, `.env.sample`, `.env.template`, `.env.dist`, `.env.defaults` hold key names, not values; blocking them would break the documented "copy the example env into a new workspace" flow.                                                                                                                     |

## Chunks

| #   | Chunk                                                                                                                                          | Proof                                                                  | State |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ----- |
| A   | `allowSecrets` recipe key (Schema, no default) and the deny-list in `matchCopy`, returning the withheld paths beside the copied ones            | `plugins/workspace-jj/test/recipe.test.ts`                             | done  |
| B   | `withheld` reaches the surface: `WorkspaceRecipeView.withheld` and `.allowSecrets`, a `withheld` column on the recipe row (migration 004), `mao workspaces recipe` lines with their one recovery hint, the recorded shape | `apps/cli/test/w1.system.test.ts`                                      | done  |
| C   | System proof: a repository with ignored files keeps only the selected ones, and `.env`/key files are never among them unless the recipe opts in | `plugins/workspace-jj/test/recipe.system.test.ts`                      | done  |
| D   | Docs: plugin README rule 10, `features.json` proof, VISION §5.5, this plan's progress                                                 | `node --run regen -- --check`, `node --run features:check`             | done  |

## Resume here

All four chunks landed (`d8-ignored-carry`). Nothing here is open. The red run was
`pnpm exec vitest run plugins/workspace-jj/test/recipe.test.ts` → 5 failed / 5 passed (every `allowSecrets` and
`withheld` assertion, plus `expected undefined to be false`) and `--project system` on
`test/recipe.system.test.ts` → 4 failed / 2 passed, the new one on
`a \`.env\` never rides into a workspace by default: expected true to be false`.

What is deliberately left alone: surfacing the withheld list on the create result itself rather than through
`workspaces.recipe` — that would grow `Workspace` for a case a second query already answers.

## Not in this plan

1. `link` (symlink shared ignored files instead of copying) stays deferred: VISION §5.26, plans/15 DL10.
2. Copy-on-write clones stay deferred: VISION §5.25, plans/15 DL9.
3. A per-installation (rather than per-project) deny-list: the list is a constant, so a project cannot shrink it and an
   installation cannot forget it.
