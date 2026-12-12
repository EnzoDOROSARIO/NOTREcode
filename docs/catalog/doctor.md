---
readme: packages/runtime/README.md
recordings: apps/cli/artifacts/doctor.txt
---

Check the installation's health in one command: home, database, config, plugins, project trust, the last-known-good build, accounts, health signals, database size, and the versions of the tools this build drives (node, pnpm, git, jj) against the oldest each one may be. Each finding is ok, warn, fail or skipped, and every warn or fail says what to do next.

## Use cases

1. **Something stopped working**: `notre doctor` names the broken piece (an invalid config, a plugin that failed to load, an untrusted project) and the command that fixes it.
2. **Check a server from your laptop**: `notre doctor --remote-url <url>` reports on the server's home, not the local one.
3. **Before asking for help**: `notre doctor --json` gives a report you can paste, with no secret values in it.
