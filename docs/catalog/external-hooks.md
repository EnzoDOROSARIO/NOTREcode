---
readme: plugins/external-hooks/README.md
recordings: plugins/external-hooks/artifacts/hooks-list-pending.txt, plugins/external-hooks/artifacts/hooks-approve.txt, plugins/external-hooks/artifacts/hooks-blocked.txt
---

Run Claude Code and Codex `hooks.json` handlers unmodified as typed contributions, each one approved by a person before it runs. Off by default.

## Use cases

1. **Keep your Claude Code hooks**: your existing format-on-save or block-rm hooks run in NOTREcode as they are.
2. **Approve before running**: a new or changed hook waits in `notre hooks list` until you approve it.
3. **Stop a hook that hangs**: `external-hooks.timeoutSeconds` ends a hook command that never exits, so one slow formatter cannot hold every tool call.

## Key settings

1. `external-hooks.timeoutSeconds`: how long one hook command may run.
