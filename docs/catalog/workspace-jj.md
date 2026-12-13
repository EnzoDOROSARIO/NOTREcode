---
readme: plugins/workspace-jj/README.md
---

One Jujutsu workspace per thread beside the project, so parallel agents never edit the same checkout; snapshot, diff, integrate and remove each one.

## Use cases

1. **Run three agents on one repo**: each thread works in its own workspace; integrate the one you like.
2. **See what a thread changed**: `workspaces.diff` shows the thread's changes against the base.
3. **Isolate work without asking**: `workspace-jj.autoWorkspace` creates a thread's workspace on its first file change.

## Key settings

1. `workspace-jj.autoWorkspace`: create a workspace for a thread automatically on its first file change.
