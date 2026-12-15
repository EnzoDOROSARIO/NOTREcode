---
readme: plugins/handoff/README.md
screenshots: plugins/handoff/artifacts/desktop-branches-03-handoff.png, plugins/handoff/artifacts/phone-branches-03-handoff.png
recordings: plugins/handoff/artifacts/threads-tree-handoff.txt
---

Hand a thread to another agent, runtime or model: continue it in place with the whole history, or start a linked thread from a compact brief.

## Use cases

1. **Switch from Claude to Codex mid-task**: `notre threads handoff --to codex` continues the same thread under the new runtime.
2. **Start fresh without losing context**: summarize a long thread into a brief that opens a new linked thread with a clean context window.
3. **Hand a stuck task to a stronger model**: when a cheap model keeps failing a step, hand the thread to a stronger one in place; it reads the whole history and picks up where the first one stopped.

## Key settings

1. `handoff.maxBriefBytes`: the largest brief a summary handoff writes into the new thread.
