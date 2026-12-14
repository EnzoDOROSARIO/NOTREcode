---
readme: plugins/project-checks/README.md
recordings: plugins/project-checks/artifacts/checks-run.txt, plugins/project-checks/artifacts/checks-done.txt
---

Declare the project's typecheck, lint and test commands once; agents and people run them on demand or after a turn, and each run leaves a receipt, so "done" means the checks passed. Off by default.

## Use cases

1. **Make "done" mean green**: after each agent turn the declared checks run, and the turn's result carries their receipt.
2. **One command for every project**: `checks.run` runs whatever this project declared, so an agent never guesses between `pnpm test` and `make check`.
3. **Refuse a done that skipped the tests**: with `project-checks.requireFor` set to `backlog.done`, an agent cannot close a backlog item until the declared checks passed and left a receipt.

## Key settings

1. `project-checks.checks`: the commands this project declares (`[{ id, command, args }]`); a trusted project can declare its own.
2. `project-checks.afterTurn`: `report` runs them when an agent turn stops, `verify` also sends a failing turn back once.
3. `project-checks.requireFor`: operations an agent may only call with a passing receipt, such as `backlog.done`.
