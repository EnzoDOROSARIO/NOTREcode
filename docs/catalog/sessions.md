---
readme: plugins/sessions/README.md
recordings: plugins/sessions/artifacts/sessions-sources.txt, plugins/sessions/artifacts/sessions-search.txt, plugins/sessions/artifacts/sessions-show.txt
---

A searchable local archive of your Claude Code, Codex, opencode and pi sessions plus NOTREcode threads, in one full-text index.

## Use cases

1. **Find that Claude Code session**: `notre sessions search "migration"` searches every harness at once.
2. **Import a session as a thread**: `sessions.import` continues an old Codex session in NOTREcode.
3. **Search only the harnesses you choose**: `sessions.sources` turns each source on or off and adds roots; NOTREcode threads are indexed by default.

## Key settings

1. `sessions.sources`: each source (`claude`, `codex`, `opencode`, `pi`, `notrecode`) with `enabled` and extra `roots`; NOTREcode threads are indexed by default, other tools opt in.
2. `sessions.home`: replaces `HOME` when finding the harnesses' session directories.
3. `sessions.batchSize`: sessions indexed per batch (20), so a search never waits for a full index.
