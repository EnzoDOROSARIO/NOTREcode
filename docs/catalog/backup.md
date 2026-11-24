---
readme: packages/runtime/README.md
recordings: apps/cli/artifacts/backup.txt
---

Back up the whole installation (database, config, plugins, lockfile, trust, optionally artifacts) to one archive, preview a restore, and restore it.

## Use cases

1. **Move to a new laptop**: `mao backup` on the old one, `mao restore` on the new one.
2. **Before a risky upgrade**: take a backup; a restore preview shows what would change before anything is overwritten.
