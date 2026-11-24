---
readme: plugins/processes/README.md
---

Long-running processes (dev servers, watchers) under a detached supervisor that survives harness restarts and hot reloads.

## Use cases

1. **Keep the dev server running**: an agent starts `pnpm dev` once; it keeps running across restarts and the agent reads its logs.
2. **Follow a watcher's output**: `mao processes follow` streams the log; a crash can wake the agent through a trigger.
