---
readme: plugins/dsh-compat/README.md
recordings: apps/cli/artifacts/dsh-inspect.txt, apps/cli/artifacts/dsh-import.txt, apps/cli/artifacts/dsh-sync.txt
---

Load existing DSH/Cordis plugins unmodified, each isolated in its own process, their tools exposed as maocode operations; map DSH profiles. Off by default.

## Use cases

1. **Bring your DSH plugins along**: `mao dsh import` runs a DSH plugin isolated; its tools appear on every channel.
2. **Check compatibility first**: `mao dsh inspect` says what would work and what is unsupported.
