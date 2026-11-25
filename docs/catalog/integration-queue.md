---
readme: plugins/integration-queue/README.md
---

An opt-in queue that lands thread workspaces one at a time per target: each entry rebases the thread onto the current base, runs the project's checks on the rebased tree, then lands it — or parks and posts what to do next into the thread. Without it, `workspaces.integrate` rebases and moves the base in one call, so two threads landing at once race and nothing checks the result.

## Use cases

1. **Land two threads without a race**: enqueue both; the second rebases onto the first's landing and its checks see the first's files.
2. **Catch a break before the base moves**: a failing declared check refuses the landing and leaves the base untouched, with the receipt id in the recovery message.
3. **A conflict is not a dead end**: a conflicted rebase parks the entry and the thread gets the resolve, snapshot, re-enqueue steps; the other entries keep landing.

## Key settings

1. `integration-queue.requireChecks`: `true` refuses to land a project that declares no checks; the default `false` lands it with a note.
2. `integration-queue.checks`: the check ids run before landing; default every check the project declares.
3. `integration-queue.paused`: holds the queue, so entries stay `queued` and nothing is claimed.
