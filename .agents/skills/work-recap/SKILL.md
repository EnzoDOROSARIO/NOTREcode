---
name: work-recap
description: Produces a consistent, evidence-backed multi-agent work recap. Use when asked where work stands, what landed in a window, what remains in flight, or the most important missing work.
---

# Work recap

## Gather evidence in order

1. Establish the window start, end and time zone; clarify ambiguous times. Inspect main's history with `jj log -r '::main@origin' --no-graph -T 'commit_id.short() ++ " " ++ committer.timestamp() ++ " " ++ description.first_line() ++ "\n"'`. Filter to the window by committer timestamp, group titles by tracker id (including Conventional Commit scopes), and retain commit IDs. Do not equate a commit with a pushed landing without verdict evidence.
2. Read the tracker file supplied by the lead. If absent, request its path or mark tracker-dependent claims unverified.
3. Read landing log verdicts: `PUSHED`, `NOT_PUSHED`, `CONFLICTS`; capture the exact verdict and first failure line. Match each verdict to its item and revision.
4. Inspect unlanded branches and workspaces for commits above `main@origin`; distinguish committed work from working-copy changes and report conflicts.
5. Inspect running threads and sessions: record name, host, ownership, state and next wake. Do not infer running status from stale notes.
6. Read relevant plan files and their `Resume here` lines.
7. Check CI for the current main tip: identify the tip and whether its own run finished green. Pending, missing, failed, or inaccessible is not green.

Use available tools and lead-supplied paths; never guess a source or invent evidence. If a source is unavailable, explicitly mark affected claims unverified. Cross-check contradictory sources and preserve the conflict. Include only relevant window work; distinguish started from finished and landed from unlanded.

## Output

Keep under approximately 60 lines. Use these five headings, in this order, and numbered lists. Cite each claim with a commit ID, exact verdict or failure line, test name, or other directly identifiable source. Mark unverified claims explicitly. If a section has no confirmed items, say so; do not silently omit it.

### TL;DR

Three lines: overall state; window outcome; biggest blocker or next priority, each with evidence.

### Done in window

One line per item: tracker id, what, commit ID. Group commits by tracker id; label missing ids unverified rather than inventing one.

### In flight

Who, where (workspace/host), state, next wake, and evidence. Mark an unknown wake unverified.

### Not finished / blocked

Item and exact blocker, quoting the first failure line where available; distinguish unfinished from blocked.

### Remaining core + most important missing

Rank by importance; tie each item to a tracker id or golden rule and evidence. Separate verified gaps from unverified hypotheses.
