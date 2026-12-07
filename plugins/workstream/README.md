# @maocode/workstream

Work as markdown, with a recap and a changelog computed from what landed ([plans/work/work-hierarchy.md](../../plans/work/work-hierarchy.md)).
One **workstream** per piece of work is the only mandatory layer; phases and plans are optional and many (a plan sits in
zero, one or many phases); checklist lines are the items. Off by default: `mao plugins enable workstream`.

## Work files

```md
---
work: plan # workstream | phase | plan
id: pn000001 # 8 characters of Crockford base32
workstream: ws000001 # every phase and plan names its one workstream
phases: [ph000001] # a plan only: zero, one or many
audience: user # optional; items inherit it, ` #internal` on a line overrides
---

# Files panel

- [ ] Highlighted lines ^aaaa0001
```

Front matter decodes through a per-kind Schema that refuses unknown keys; a checklist line carries at most one `^id`
and one `#user` / `#internal`. `node --run plans:check` runs `WorkstreamCheck.run` over `plans/` and the revisions in
`trunk()..@`: malformed files, duplicated ids, dangling `workstream:` / `phases:`, a phase of another workstream, and
trailers naming ids no file holds.

## Evidence

A landed revision names items in trailers: `Work-Item: <id>` advances, `Work-Done: <id>` finishes, `Work-Revert: <id>`
cancels one item, a `This reverts commit <hash>` line cancels a whole revision, and `Work-Projection: ticks` marks the
lander's tick revision, which the recap skips. A ticked box with no trailer is reported as claimed, never as done.

`Changelog: <sentence>` (several allowed) or `Changelog: none` is the revision's changelog decision, made when it lands
(WH29). `plans:check` warns about a pending revision without one, and land-line prints how many a line is missing.

## Operations

| Operation              | Kind     | What                                                                                                            |
| ---------------------- | -------- | --------------------------------------------------------------------------------------------------------------- |
| `workstream.recap`     | query    | `{ from, to?, root? }`: every changed item with its state and revisions, unattributed revisions                 |
| `workstream.changelog` | query    | the window's `Changelog:` sentences by area, subjects of `feat`/`fix`/`perf` revisions with none, and `missing` |
| `workstream.check`     | query    | the `plans:check` rules over the working copy and `trunk()..@`                                                  |
| `workstream.link`      | mutation | a thread works on these workstreams, phases, plans or items (several at once)                                   |
| `workstream.unlink`    | mutation | removes links                                                                                                   |
| `workstream.thread`    | query    | a thread's links; the context column's **Work** card reads it                                                   |

Each is an agent tool, an MCP tool, a `mao workstream …` command and a palette row. The recap reads jj directly
(`src/repo.ts`, read-only): `vcs.log` and `vcs.show` give first lines and changed paths, not whole descriptions of many
revisions or file contents at a revision.
