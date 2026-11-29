---
name: changelog
description: Writes landed work up as a product changelog — what changed for a user, grouped by area, in plain language — then what is in flight, what is unfinished or blocked, and what is most important and still missing. Use when asked where work stands, what landed in a window, what a user can now do that they could not before, or what remains to be done.
---

# Changelog

A recap is changelog copy, not an engineering report. It answers one question for someone who uses the product: what
can I do now, or do better, that I could not before? Everything else in this file is evidence gathering — the
evidence stays out of the text unless the requester asks for it.

## Gather before writing

1. Establish the window: start, end and time zone; ask when a time is ambiguous. Read main's history
   (`jj log -r '::main@origin'`) and filter it by committer timestamp. Do not equate a commit with a landing.
2. Read the tracker file the lead names. If none was named, ask for its path, and treat anything that depended on it as
   unverified rather than guessing.
3. Read the landing verdicts (`PUSHED`, `NOT_PUSHED`, `CONFLICTS`) and the first failure line of each. A verdict is
   evidence for your own filing, not a word that appears in the changelog.
4. Inspect unlanded branches and workspaces above `main@origin`: separate committed work from working-copy changes, and
   note conflicts.
5. Inspect running threads and sessions: name, host, ownership, state, next wake. Never infer running state from notes.
6. Read the relevant plan files and their `Resume here` lines.
7. Check CI for the current main tip and whether its own run finished green. Pending, missing, failed or inaccessible
   is not green.

Cross-check contradictory sources and keep the conflict visible instead of picking a side. If a source is
unavailable, say which claims it would have covered and mark them unverified.

## Keep the evidence, leave it out of the text

For every line you write, keep one private evidence line naming its source: the commit, the verdict and its first
failure line, the thread and host, the plan section, the check that passed. Print that list only when the requester
asks for proof, and then print it entire, as an appendix under `### Evidence`, rather than sprinkling it through the
prose. A line you cannot trace does not go in.

## Output

Under about 60 lines, in this order. Write in the product's own voice: what a person using it sees, names, clicks or
reads. Group by area, and use only the areas that have something in them — CLI, web, TUI, agents, fleet, plugins, runs
and automation, and so on for this product. One line per change. Prefer the user-facing consequence over the
mechanism: "a refusal now names the command that fixes it", not "the error carries a hint field".

Never print, unless the requester explicitly asks for them: commit IDs, jj changes or refs, tracker IDs, test names,
file paths, operation IDs, span names, verdict codes, or a quote of a stack trace or failure line.

### What changed

One short paragraph saying what this window amounts to for a user, then the areas as `####` sub-sections. Each line is
a change, not a task: what someone can now do, see, or stop worrying about. Past tense, no bullet longer than two
lines. A fix belongs here stated as the behavior that now holds, not as the bug that was there. Mark anything you could
not confirm with `(unverified)`.

### Technical notes

At most four lines, and only for internal changes a maintainer would be wrong to miss: a contract or storage change, a
format or config migration, a budget moved, a plugin API break, an operation renamed. Plain sentences; keep the IDs
and paths out here too. Say "none this window" when there is nothing at this level.

### In flight

Who is working on what, where it stands in user terms, and what a user will see when it lands. Name a next wake only
when one is known; otherwise say the wake is unknown.

### Not finished or blocked

Two kinds, kept apart: unfinished (in progress, no obstacle) and blocked (an obstacle, named as what has to happen and
who can make it happen). Where the obstacle is a machine or a remote host, say which one.

### Most important, and missing

Three to five ranked lines. Each one says what a user cannot do today and why it matters, and whether it is a verified
gap or a hypothesis. This is the section a reader acts on; keep it free of anything already said above.

If a section has nothing confirmed, write one line saying so rather than dropping it.
