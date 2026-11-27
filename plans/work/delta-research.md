> Status (2026-11-27): **Decided; research**. Comparison and selected checkpoint/diff ideas: wlqnuork, rvzvvyxk, uotxnntk; replacing jj and mirroring threads did not land.

# delta.dev research: replace jj, write a plugin, or borrow parts?

Read-only research, 2026-11-26. Base: `main@origin` `ff455c9aff47`. Skill: `adopt-from-reference`.
Reference: delta.dev docs and Zed blog (fetched 2026-11-26), `zed-industries/delta-claude` (GitHub API, pushed 2026-11-26).

## 1. What Delta is

1. **Delta** ([delta.dev](https://delta.dev/)) is a desktop, web and phone app from Zed Industries: "the code forge built
   for agents". Its unit of work is a **thread** (a conversation plus its worktrees). It replaces pull requests with
   review threads ([public beta post, 2026-09-16](https://zed.dev/blog/delta-public-beta)).
2. **DeltaDB** ([deltadb](https://delta.dev/deltadb), [blog](https://zed.dev/blog/introducing-deltadb)) is a replicated
   database. It stores every edit and every message as a stable-id "delta", with CRDT worktrees. **It does not replace
   Git.** "Commits, branches, and remotes stay in Git." A project must be a Git checkout with a configured remote
   ([Delta & Git](https://delta.dev/docs/concepts/delta-and-git)).
3. **jj** has "early support, colocated mode only". Delta runs `jj git init --colocate` in its managed checkouts and
   keeps the jj op log when it archives a checkout. Its own docs call this support incomplete.
4. **License:** proprietary. Evidence: `zed-industries/delta-nix` says "Delta itself is proprietary", and there is no
   DeltaDB repository. A press report says Zed plans to open-source DeltaDB
   ([AlphaSignal](https://alphasignal.ai/news/zed-launches-delta-a-standalone-app-built-for-ai-agents-writing-your-code));
   no repository proves it yet. The only open code is the Claude Code plugin `delta-claude` (TypeScript, AGPL-3.0, 50
   stars, created 2026-10-01).
5. **Maturity:** private beta since 2026-08-12, public beta since 2026-09-16. Zed reports 33 people and 570 changes to
   their own main without PRs. Free during the beta; Pro costs $10 a month
   ([pricing](https://delta.dev/pricing)). The CLI is beta, with plugin contract v8 since Delta 0.22.0
   ([build a plugin](https://delta.dev/docs/cli/build-a-plugin)). It needs a Zed account and an organization.
6. **Install:** `curl -fsSL https://delta.dev/install.sh` (CLI) ([cli](https://delta.dev/cli)), the desktop app for
   macOS, Linux and Windows, or `nix run github:zed-industries/delta-nix` (Linux only).
   **Trap:** on this machine, `delta` on `PATH` is already dandavison's git-delta pager (`delta 0.20.1`, from
   `~/.nix-profile`). The two binaries clash by name.
7. **Roadmap** ([roadmap](https://delta.dev/roadmap)): ACP support, more CLI plugins (Codex, Pi), sandboxing, a Delta MCP
   server, agent-to-agent coordination, conversation branching and a graph view.

## 2. Delta vs jj (as maocode uses jj)

| Axis | jj 0.46 (maocode today) | Delta / DeltaDB |
| ---- | ----------------------- | --------------- |
| Model | Local DAG of changes, op log, working copy = commit | Git commits + a cloud-replicated stream of deltas (edits, messages, comments) between commits |
| Conflicts | First-class, committed, `conflicts()` revset | CRDT merges concurrent edits inside one worktree. Between worktrees, a "Merge" subthread does it (docs truncated, ⚠ unverified). Git conflicts stay at commit level |
| Workspaces | `jj workspace add`, one per thread, shared store | Managed checkouts (not git worktrees), APFS/Btrfs copy-on-write clones for subagents, removed on archive and re-created on reopen |
| Remotes / git | Colocated git, nothing pushed by maocode | Git remote required. Adds a `local` remote that points back at your checkout |
| Offline / local-only | Yes | No. Needs an account, sync, and a remote even for a private thread |
| Speed | Measured locally (`workspaces.revision` +10–40 ms) | Not measurable without an account: ⚠ unverified |
| Agent-friendliness | argv CLI, templates, revsets | `delta --json …`, versioned contract (`thread contract` → `{min,max}`), idempotent `(source, external-id)` |

Conclusion: Delta is **not a jj replacement**. It is a collaboration layer above Git that would sit beside jj.
Replacing jj would mean giving up local-first work, the op log and first-class conflicts, and depending on one vendor's
cloud.

## 3. How maocode uses VCS today (main@origin)

1. `plugins/workspace-jj` (README, `src/workspaces.ts` 961 lines, `jj.ts` 170, `git.ts` 353). It creates one workspace
   per thread at `<project>-threads/thread-<id>`. Its operations are `workspaces.{create,get,list,status,diff,revision,
   snapshot,integrate,remove,recipe,project}`. A recipe (`.maocode/workspace.json` + `.worktreeinclude`) copies files,
   assigns ports and runs setup. Multi-repo projects are supported. Git is a peer of jj.
2. **The backend seam does not exist as an interface.** `RepoVcs` is a closed `'jj' | 'git'` union in `contracts.ts`.
   `workspaces.ts` dispatches with `if (repo.vcs === 'git')` / `isGit(repo)` branches (about 15 sites, for example
   L206, L410, L424, L594). `checkpoints/src/{jj,git}.ts` duplicate the split, and leftovers has `jj-leftovers.ts`.
   There are no `impl`-per-vcs contributions.
3. `plugins/checkpoints` takes a checkpoint each turn through an `around` on `runs.start`. A checkpoint records the jj
   op, change and commit ids, or blobs. `checkpoints.rewind` restores files and conversation in one transition.
   Runs also record `workspaces.revision` at each model step.
4. `plugins/integration-queue` lands threads one at a time per target: rebase (`land: false`), checks, then land with
   `expectedBaseCommits`.
5. `plugins/leftovers` lists the `workspace` and `jj-workspace` kinds. `plugins/reviews` provides a gate with a diff,
   line comments, and accept/requestChanges.
6. Commit trailers are in progress: `.tmp/plans/team-space.md` §B adds a `trailers` input to snapshot/integrate
   (`Maocode-Thread: mao://…`). Today `rg trailer` finds nothing on main.

## 4. Ideas and verdicts

| # | Item | Delta source | Verdict | Why (PRINCIPLES / AGENTS) | Lands in |
| - | ---- | ------------ | ------- | ------------------------- | -------- |
| 1 | Replace jj with Delta | DeltaDB | **reject** | Delta is not a VCS on its own (Git stays). It is proprietary, cloud-only and has no local mode, which breaks "Local-capable" (axiom 3) and "Decentralized by design" | — |
| 2 | `workspace-delta` backend behind `workspaces.*` | managed checkouts | **reject** | There is no local repository for it to manage. `delta worktree create/mount` runs beside a Git checkout, not instead of one, so the backend would be "git + a sync daemon" | — |
| 3 | Extract a `VcsAdapter` seam (impl per vcs) | — | **defer** | Today 2 backends hide behind about 15 branches. The adapter would need ~9 methods (create, status, diff, revision, snapshot, integrate, remove, headOf, leftovers scan/reap), the union opened into a registered id, and checkpoints moved onto it. Estimate: 1 executor-day plus system tests. Trigger: a third real backend (Sapling, Pijul) or a user request | `plugins/workspace-jj` |
| 4 | `delta-share` plugin: mirror a maocode thread into a Delta thread through the `delta --json` CLI (`thread create`, `worktree mount --existing-checkout`, `thread append` with ACP v2 records) | build-a-plugin docs, delta-claude | **defer** | It fits golden rule 7 (wrap the official CLI) and costs nothing when unused (off by default). But it sends code and conversation to Zed's cloud, the CLI contract is beta, and the records are ACP v2, which waits on H23 (ACP). Trigger: H23 lands, and a teammate actually uses Delta. Read delta-claude for its behavior only: AGPL, so copy no code | new `plugins/delta-share` |
| 5 | Diff comparisons: base, last commit, **last turn**, **from this message** | review-and-sync | **adapt** | `workspaces.diff` only diffs from the base. Checkpoints and run revisions already hold the commit at each turn and step. Add `from: { checkpointId \| runStep }` to `workspaces.diff` (or `checkpoints.diff` with a patch), plus a "diff from here" action on a message. Gap: review of agent work | workspace-jj, checkpoints, web |
| 6 | Per-person "Seen" mark per file, cleared when the file changes again | review-and-sync | **adapt** | A small state in reviews keyed by `(review, file, person, contentHash)`. Helps on big agent diffs | `plugins/reviews` |
| 7 | Review subthread in a forked worktree, verdict, "Pull Changes" from the verdict snapshot | review-and-sync | **defer** | `reviews` already has accept/requestChanges, and `threads.fork` exists. The new part is a reviewer agent in its own workspace branched from the thread head. Trigger: a reviewer-agent run in reviews needs edits | reviews + workspace-jj |
| 8 | "Change guide": the reviewer agent writes an ordered walkthrough with focused hunks, not a file list | review-and-sync | **adapt** | A prompt or skill for the reviewer agent, cheap to add. Its quotes are checked with the existing `verifyQuotes` (PE2) | reviews skill |
| 9 | Copy-on-write clones for new workspaces (APFS `clonefile`, Btrfs reflink) | worktrees docs | **adapt** | The recipe copy step and `pnpm install` dominate workspace creation. `cp -c` / reflink for copied files and `node_modules` could cut setup time. Measure first (AGENTS "measure first"). Falls back to a plain copy | workspace-jj recipe |
| 10 | `.agents/linked`: symlink shared ignored files (e.g. `.env`) instead of copying them | worktrees docs | **adapt** | Add a `link` globs key to the recipe, beside `copy`. Do not add a second manifest format (coherence filter). Reading `.agents/prepare` is rejected: our recipe `setup` already does that job | recipe schema |
| 11 | Re-create the checkout when an archived thread is reopened | worktrees docs | **defer** | leftovers already removes archived threads' workspaces, and with jj their commits stay in the store (⚠ verify that `jj workspace forget` keeps `@` visible). `threads.unarchive` could call `workspaces.create -r <recorded head>`. Trigger: a user reopens an archived thread | workspace-jj around `threads.unarchive` |
| 12 | `local` remote so an agent can push into your checkout | delta-and-git | **reject** | jj workspaces share one store, so a thread's revisions are already visible from the main checkout | — |
| 13 | Real-time CRDT worktree shared across machines | DeltaDB | **reject** | Very large, and the Yjs work stays scoped to drafts (`plugins/drafts`). Fleet delta sync and federation cover cross-machine work. Not a gap anyone measured | — |
| 14 | Versioned CLI contract probe (`--json … contract` → `{min,max}`) | build-a-plugin | **adapt** | A cheap pattern for `agent-runtimes` wrappers: probe the wrapped CLI's version range once and give a recovery hint instead of breaking | `plugins/agent-runtimes` |
| 15 | Idempotent external session key `(source, externalId)` | build-a-plugin | **adopt** | This is how JC1 (capture external sessions) should key imports: a retry returns the same thread | JC1 work |
| 16 | Thread-centric landing without PRs ("continuous engineering") | public beta blog | **reject (have)** | The integration queue already lands from a thread with checks and no PR. Record it in COMPARISON as a shared trait | COMPARISON |
| 17 | Comments anchored to stable edit ids, so they survive code movement | DeltaDB blog | **defer** | Needs per-edit identity, which we do not record. Review line comments stay `file:line` on a patch. Trigger: comments going stale after a rebase is reported | reviews |

Count: 17 items. adopt 1, adapt 7, defer 5, reject 4 (one of them marked "have").

## 5. Watchtower, COMPARISON.md, plans/15

1. **Watchtower: yes.** Add `delta` as a closed product (docs only) in `plugins/watchtower/src/catalog.ts` `projectIds`
   and in its source options. Its `docsUrls` are the docs pages above plus `delta.dev/roadmap`. Keep it distinct from
   `zed` (the Zed agent panel), because Delta is a separate app.
2. **COMPARISON.md: yes**, through `watchtower.report`. Add a "Delta" row under closed products, and curated cells:
   multiplayer threads (yes, real-time), reviews with verdict (yes), per-turn rewind of files and conversation (yes:
   "revert the conversation, restoring worktrees"), local-first (no), ACP (in progress).
   "They have, we don't": rows 5, 6 and 9.
3. **plans/15: yes.** Add a "Delta (Zed)" section with ids DL1–DL17 mapping to the table above, and add the source line
   to the Sources paragraph. Put #5, #9 and #10 in the "Prioritized" list.

## 6. Recommended next step

One small plan, no VCS swap: **#5 "diff from a turn or message"** (workspace-jj + checkpoints, real jj system test),
then **#9/#10 recipe `link` + CoW copy** behind a measured bench (`bench/` create-workspace time before and after on
the maocode repo). Add Delta to watchtower and plans/15 in the same wave as a docs-only change.

## 7. Open questions

1. Does anyone on your team use Delta? Only that would justify #4 (`delta-share`).
2. Does #9 run only on macOS (APFS clonefile), or must it also work on Linux reflink filesystems?
3. Should #3 (the VCS adapter seam) happen before a third backend shows up, as an architectural cleanup?

## Lead decisions 2026-11-26 18:00

1. No VCS swap, no workspace-delta backend. Per-VCS interface (#3): deferred until a third backend.
2. Next: #5 (diff since a turn / a message, from checkpoints) with a real jj system test.
3. #9 copy-on-write workspace clones: macOS APFS (clonefile) and Linux reflink (btrfs/xfs), falling back to the current copy; behind a before/after bench of workspace creation. #10 `link` key in the workspace recipe in the same chunk.
4. #15 adopt in the session-import plugin. #6, #8, #14 queued as small chunks.
5. Delta goes to watchtower (own docs-only entry), COMPARISON.md and plans/15, together with Amp (docs-only change).
6. #4 delta-share waits on the user's answer (does the team use Delta?).
7. User 18:05: the team does not use Delta → #4 delta-share rejected.
