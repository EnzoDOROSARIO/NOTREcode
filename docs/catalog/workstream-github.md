---
readme: plugins/workstream-github/README.md
---

Projects the work files onto GitHub Issues: a phase owns a milestone, a plan an issue whose body is its task list, and a task is one line of that list. The repository owns a node's title, checklist and status; an assignee, a priority and comments stay in the tracker, and a tracker edit to a repository-owned field becomes a proposal instead of an overwrite. Off by default: it writes to a real repository.

## Use cases

1. **Preview the projection**: `notre workstream sync --backend github:astahmer/NOTREcode --from <last synced>` reads the tracker and lists the issues and milestones it would create, update or close, writing nothing.
2. **Write it once a person agrees**: the same command with `--no-dry-run` runs the pass as a durable, fenced run; each write is one journaled activity, so a crash resumes without sending it twice.
3. **Review what the tracker changed**: `notre ops run workstream.proposals` lists the title, checklist or status edits made on GitHub; `notre ops run workstream.intake` writes them into the work file as one `notre-sync` revision per ten-minute window, for a person to accept or reject.
4. **Follow a plan in GitHub**: a reopened or closed issue never marks work done by itself: the work files stay the source of truth and the issue shows what landed.

## Key settings

1. `workstream-github.repo`: the repository whose Issues hold the work (`owner/name`, default `astahmer/NOTREcode`).
2. `workstream-github.id`: the binding a sync selects and a work file's `links:` names (default `github:<repo>`).
3. `workstream-github.command` / `workstream-github.args`: the `gh` executable and arguments before every call (a wrapper or a fake in tests).
