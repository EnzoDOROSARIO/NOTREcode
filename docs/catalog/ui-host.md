---
readme: packages/runtime-contracts/README.md
---

The UI plugins contribute (panel kinds, slot items, status items, context cards) and the prebuilt UI files they serve: the `ui.*` base every web shell and agent reads, with no layout of its own.

## Use cases

1. **See what the UI can show**: `notre ui contributions` names every panel kind and slot item the loaded plugins contribute, so an agent can open the right one without guessing.
2. **Read the thread's cards from a terminal**: `notre ui context-cards` and `notre ui status-items` print what the web shell's cards and status bar say now.
3. **Ship a plugin's own screen**: a plugin's prebuilt UI folder is served under its id, so the web shell loads it without a rebuild.
