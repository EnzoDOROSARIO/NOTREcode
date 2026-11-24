---
name: adopt-from-reference
description: Take only what fits from a reference project (dshfiles, t3code, opencode, codex, pi, any repo under ~/.references) into maocode — inventory what it has, filter by PRINCIPLES.md and the current gaps, log every item as adopt / adapt / reject with a reason, keep provenance and license, rewrite to maocode conventions, and prove each adopted item with a check that can fail. Use when asked to get inspired by, borrow from, port, compare with or "take the good parts of" another project, or to adopt its lint rules, skills, tooling or plugin ideas.
---

# Adopt from a reference

A reference is **evidence of what works elsewhere**, not a backlog. The output is a short adopt/adapt/reject log and a
few proven changes, never a copy of the reference. For porting one whole DSH plugin, use `migrate-dsh-plugin`; for
product-level ideas across many projects, the shared log is [plans/15-inspiration.md](../../../plans/15-inspiration.md).

## 1. Scope the borrow

One area per run: "dshfiles lint setup", "t3code session restore", "opencode permission prompts". Name the reference
path (`~/dev/dshfiles`, `~/.references/<name>`) and the maocode counterpart you will compare against.

## 2. Inventory both sides

List the reference's items for that area with file evidence (rule files, config keys, operations, scripts), then the
maocode equivalents. Read the real files, not the README's claims, and note the version or revision.

```sh
ls <ref>/<area>; grep -rn "<concept>" <ref>/<area>    # what exists there
grep -rn "<concept>" packages plugins tooling         # what exists here
```

## 3. Filter

An item passes only if all hold (the coherence filter of plans/15):

1. **No parallel concept**: it lands on an existing operation, plugin, rule set or tool; never a second way to do
   the same thing (one checker per rule, one ledger per fact).
2. **A seam, not a fork**: a contribution, a rule in our plugin, a config default; never vendored code edited in place.
3. **Free when unused**, and **on every channel** when it is a capability.
4. **Fits a principle or closes a gap**: cite the PRINCIPLES/AGENTS rule or the `plans/14-gap-audit.md` row.

Reject what is specific to the reference's runtime (DSH Host files, Cordis, React), what contradicts our conventions,
and what nobody needs yet. A rejection with a reason is as valuable as an adoption.

## 4. Log every item

| Item | Source (path, revision) | Verdict | Why | Where it lands | Proof |
| ---- | ----------------------- | ------- | --- | -------------- | ----- |

Verdicts: `adopt` (as is), `adapt` (intent kept, reshaped), `reject` (reason required), `defer` (fits, not now: say
what would trigger it). Keep the log next to the skill run (a `references/<topic>.md`) or in plans/15 for product ideas.

## 5. Provenance and license

Check the reference's license (`LICENSE`, `package.json`). MIT/Apache: keep a header naming the source file and
revision. No license file: name the repo, path and author in a header and the README, and copy only when the author
is the user or permission is explicit. Never copy secrets, local paths or personal config.

## 6. Adapt to maocode

Rename to maocode terms, scope paths to `packages|plugins|apps/*/src`, Effect 4.1 APIs (no `effect/unstable/*`), no
`node:*`, Schema contracts, hints on errors, `<subject> <verb>` spans. Drop options the reference needed and we do not.

## 7. Prove it

Each adopted item gets a check that could fail: a test, a bad/good fixture pair, an audit rule firing. Lint rules are
measured before they are switched on: count findings on the current tree; 0 → `error`; a few → fix them or start at
`warn` and say how many; many → `warn` and file the cleanup. Run the repository checks and report new findings
separately from the baseline.

## 8. Report

```
Reference: <repo>@<rev> <area>   Items: <n> (adopt <a>, adapt <b>, reject <c>, defer <d>)
Landed: <files>   Proof: <command> → <result>
New findings: <rule> <count> (warn) …   Baseline: <what was already failing>
Unverified: <what>
```

## Worked example

[references/dshfiles-lint.md](references/dshfiles-lint.md): dshfiles' ast-grep rules, oxlint config and
`effect-migration` repo rules compared with maocode's `.oxlintrc.json` and `tooling/antislop`, the full log, and the
measured counts that decided `error` vs `warn`.
