---
readme: plugins/instructions/README.md
recordings: apps/cli/artifacts/context.txt
---

Finds which AGENTS.md, CLAUDE.md and rule files apply to work in a directory and to the files touched, in a fixed order, with the reason each one loaded.

## Use cases

1. **Use your existing AGENTS.md**: agents load it, plus nested ones closer to the files they edit.
2. **Debug "why did the agent ignore my rule?"**: `instructions.list` shows which files loaded and why.
