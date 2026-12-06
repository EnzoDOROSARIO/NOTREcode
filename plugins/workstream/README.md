# @maocode/workstream

The work hierarchy (one workstream › any number of phases and plans › items) and a recap computed from what landed, decided in
[plans/work/work-hierarchy.md](../../plans/work/work-hierarchy.md). Slice 1: the pure core, no operations yet.

1. `WorkMarkdown.parse({ path, text })` reads a work file: front matter `work: workstream | phase | plan`, `id`,
   `workstream` (the one mandatory layer), a plan's `phases` (zero, one or many), `audience`, and the checklist lines with their ` ^<id>` and ` #user` / ` #internal` marks.
2. `WorkTrailers.parse(description)` reads a landed revision's `Work-Item`, `Work-Done`, `Work-Revert` and
   `Work-Projection` trailers and a "This reverts commit" line.
3. `WorkRecap.compute({ history, before, after })` folds every landed revision reachable from `to` against the work
   files at both tips: done, partial, claimed, reverted, removed and moved items, unattributed revisions and unknown
   ids, in a fixed order; `WorkRecap.changelog` keeps the finished items whose audience is the user.

Next (slice 2): the `work.tree`, `work.get`, `work.check`, `work.recap` and `work.changelog` operations over `vcs.log`
and `vcs.show`, which make this a loaded plugin on every channel.
