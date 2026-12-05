---
name: ask-opinion
description: Get a second opinion from another lead or agent before building a UI or design decision — describe the user's need neutrally (what a person is trying to do, not "our panel"), ask which software solved it best and what to replicate or adapt, then fold the answer into the plan. Use with replicate-best before a redesign, when two approaches look equally good, or when the owner says "validate with the lead" or "ask for more ideas".
---

# Ask for an opinion

A reviewer who sees "our Workspaces panel" anchors on the existing screen. A reviewer who sees the need proposes
what good software does. Ask about the need.

## 1. Write the question

1. The person and the task, in plain words: "A developer runs several AI agents, each in its own git/jj working
   copy, and wants to see at a glance which copies have unlanded work and land one."
2. The constraints that matter: phone 390 px and desktop, keyboard, it must work when other features are off, data
   available (name what exists), what must stay a person's decision.
3. What you already found (references from `replicate-best`) and your default, so the answer can disagree.
4. Never paste the current screen, its labels or its code. No "our panel", "the current view", file paths.
5. Ask for: the 2–4 products that solve this best, what exactly to copy from each, what to skip, and one idea you
   did not list.

## 2. Send it

1. The other lead: `dshx_comm_send` to the maocode lead session with `intent: request` and a correlation id per
   topic. Number the questions and state your default for each so the answer can be "yes to 1–3, 4: …".
2. For breadth, also ask one fresh agent (no repository context) the same neutral question.
3. Keep working on what the answer does not block.

## 3. Use the answer

1. Merge the answers with your research table (element → best product → copy/adapt/skip).
2. Record the decision and who agreed in the research doc or the plan.
3. The owner's word wins over any lead's. If the answers conflict and the owner is reachable, ask him with both
   options and their references.
