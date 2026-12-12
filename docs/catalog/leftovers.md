---
readme: plugins/leftovers/README.md
---

What the installation no longer needs, in one preview: orphaned processes, thread workspaces whose thread is archived or gone, parked runs and expired artifacts. `leftovers.remove` removes only what a fresh list still shows, each through the operation that owns it.

## Use cases

1. **A dev server left running after its supervisor restarted**: `notre leftovers` lists the process as `process:<name>` (alive, output lost) and `notre leftovers remove <id>` stops it through `processes.stop`.
2. **Threads archived or purged but their folders remain**: the workspace is listed as `workspace:<thread>`; removing it forgets the JJ workspace and deletes the folder, or reports the unintegrated changes that block it.
3. **A run parked on an approval nobody answered**: past the grace period it is listed, and removing it cancels the run instead of leaving it parked forever.

## Key settings

1. `leftovers.kinds`: which kinds to fan out over; dropping one hides that kind and its owner's leftovers are not listed.
2. `leftovers.olderThanDays`: the grace period, so something just stopped being used is not offered for removal yet.
