---
readme: plugins/watchtower/README.md
recordings: plugins/watchtower/artifacts/watchtower-scan.txt
---

Watches the harnesses NOTREcode competes with or learns from and keeps the feature map and COMPARISON.md current.

## Use cases

1. **Know what changed upstream**: `notre watchtower scan` summarizes new commits in the tracked projects.
2. **Weekly comparison**: the weekly run updates the feature map.
3. **Correct the comparison by hand**: `watchtower.curated` overrides a feature's status for a project, with your evidence.

## Key settings

1. `watchtower.sources`: the watched projects (`id`, `name`, `cohort`, `repo`, `localPath`, `docs`, `changelog`, …), 33 defaults in 6 cohorts.
2. `watchtower.maxCommits`: commits kept per source per scan (default 50); `watchtower.commandTimeoutMs` kills a slow git or `--help` command.
3. `watchtower.curated`: `{ feature, project, status, evidence }` overrides of the built-in feature baseline.
4. `watchtower.summarize`: summarize each changed source through `models.invoke` during a scan; off by default because it spends tokens.
