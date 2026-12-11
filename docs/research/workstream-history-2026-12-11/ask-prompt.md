Answer from knowledge only; do not run commands or edit files.

A software team (one owner plus several AI coding agents working in parallel) keeps its work list as plain text files in a version-controlled repository: one file per stream of work, each line an item with a stable short id, a state word (not started, in flight, partial, landed, dropped), a one-line description and evidence (commit ids). A web panel shows these items as a list, a kanban board and a changelog. Agents and the owner both edit the files; changes reach the main line through a landing queue, many times a day. Commits that finish an item can carry machine-readable trailers naming the item ids they advance or finish.

What goes wrong: the owner opens the panel after a day away and cannot tell what changed. Which items were added today, which moved from in flight to landed, which were reworded, split, dropped or reopened, by whom (which agent or person) and why. When an agent wrongly closes or rewrites an item, there is no easy way to see the earlier version or put it back. He asks "did you not update anything?" and nobody can show him.

Constraints: the text files stay the single source of truth (no second database of record); everything must work from a phone (390 px) and a desktop, by keyboard too; agents must be able to read the same history through an API, not only people through the UI; history must never be rewritten or silently lost; restoring an old version is an explicit action, never automatic; cheap to compute (thousands of items, hundreds of commits a day).

Questions:

1. Which 2–4 products solve "what changed in this work item / this board, by whom, when, and undo" with the best UX? Consider issue trackers, project boards, docs with page history, and anything else. Why those?
2. What exactly to copy from each (layout of the activity feed, grouping, filters, diff of a field, attribution, restore/undo), and what to skip.
3. The usual way to make this kind of history good, step by step, for both a per-item view and a whole-board "since you last looked" view.
4. One idea we would not think of.

Keep it under 900 words, numbered lists.
