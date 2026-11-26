---
readme: plugins/code-intel/README.md
---

Format-on-write and language-server diagnostics arrive in the result of the edit that caused them, so the agent sees its errors immediately.

## Use cases

1. **Catch type errors as the agent edits**: diagnostics come back with the edit result, no separate typecheck round.
2. **Ask for symbols**: `code.symbols` lists a file's symbols for navigation.
3. **Rename or fix, preview first**: `code.renamePreview` and `code.actions` show the per-file diff, then `code.rename` and `code.applyAction` apply it through the same approvals as any edit.

## Key settings

1. `code-intel.formatting`: format a file after each write.
