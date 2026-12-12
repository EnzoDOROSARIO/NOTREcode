# burst

The repeatable form of the Flash burst: many small independent slices, one cheap executor per slice that writes one
commit and proves it with a precheck receipt, then one strong integrator that dedupes, rebases, fixes and queues the
stack. The playbook is the "Burst mode" section of the [plan-and-delegate skill](../../.agents/skills/plan-and-delegate/SKILL.md);
this folder is the part a machine can check.

```sh
node --run burst:plan -- --manifest .agents/skills/plan-and-delegate/burst/manifest.example.json
node --run burst:plan -- --manifest <file> --json          # what the workflow template consumes
node --run burst:precheck -- --slice docs-sweep            # the executor's one command, before its commit
node --run burst:tally -- --tally tally.json --ledger ledger.tsv --out tally.md
```

## The manifest

One JSON file: `version: 1`, an `id`, a `title`, the `expectedBase` the slices were planned on (`main@origin`'s commit
id, or `null`), and its slices. A slice is `{ id, title, touchset, acceptance, precheck }`: a slug, what it does, the
**exact** files it may write, how a person checks it, and the one command it runs before its commit.

`burst:plan` refuses, each refusal naming the fix:

1. a live-child cap below 1 or over 12 (the session's cap);
2. an empty manifest or a slice that is not a slug;
3. two slices sharing a file, a glob, a directory, an absolute path, a traversal or a reserved `.git`/`.jj`/`.notrecode`
   segment — the same [`PathClaims`](../../packages/task-graph/src/claims.ts) rule an executor order and a swarm task obey;
4. a moved base: `expectedBase` is not `main@origin` any more, so a repo-wide change (a rename, a respell, a
   regeneration) is in flight and the slices must be replanned once it lands.

It then prints the waves (`--json` for the template): each wave fits the cap, and no wave starts before the previous one
reported. The template is [`.agents/skills/plan-and-delegate/burst/workflow.js`](../../.agents/skills/plan-and-delegate/burst/workflow.js);
it returns one `{ commit, paths, receipt }` per slice, in wave order, for the integrator.

## The precheck receipt

`burst:precheck` runs three checks in its own workspace, cheap on purpose:

1. `fmt` — `oxfmt --check --no-error-on-unmatched-pattern` over the files `@` changed;
2. `lint` — `node --run lint:changed` (the oxlint ratchet read on one change);
3. `tests` — `node --run test:select -- --base <base> --run`, the test files that change must run from Vitest's own
   record (nothing selected starts no Vitest; a toolchain change escalates to the whole unit project, which is a reason
   to split the slice, not to skip the check).

Typecheck and knip are **pooled for the integrator** on the fleet host: one run covers the burst, so an executor does not
pay for it and the integrator owns it. A fresh JSON receipt lands under `.notrecode/burst/receipts/<commit>.json` (not
tracked; `.notrecode/burst/` is in `.gitignore`): `{ version, sha, base, slice, files, checks, ok }`, one entry per check
with its command, status (`passed`/`failed`/`timed-out`/`skipped`), exit code, seconds and the last 2 000 characters of
output. `ok` is computed, never typed: the tool refuses a receipt that calls itself ok over a failed check, and one whose
commit id moved while the checks ran (the receipt proves the tree it read).

The executor's order matters: `jj describe` first (the description is part of the commit id), then the precheck, then
`jj new`. Editing after the receipt invalidates it, and the integrator reruns what it cannot believe.

## The tally

The tally is the burst's success measure, so it may not round up. Rows come from the integrator (`commit`, `title`,
`line`, `outcome` AS-IS / FIX / DROP, `notes`); the **status** comes from the landing queue's own `ledger.tsv`
(`<seq> <time> <branch> <state> <detail>`, append-only), and a row reads `landed` only on a `pushed` event — `queued`,
`running`, `refused`, `host-failed` all read as they are. The 2026-12-12 Flash burst file is the shape `burst:tally`
reproduces: the header, the legend and one table row per commit.

The writer refuses a FIX or a DROP with no reason, an AS-IS row that never reached a line, a non-commit row and one
commit named twice. A dropped slice names the commit that superseded it, so nothing looks lost.

## Rules and tests

The manifest's refusals, the tally's landed-only-on-pushed rule and the receipt's `ok` rule are unit-tested in
[`test/`](test) — a red receipt, a moved base and a hand-edited `ok` fail before the change that would hide them.
