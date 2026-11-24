---
readme: plugins/policies/README.md
recordings: apps/cli/artifacts/policies-save.txt, apps/cli/artifacts/policies-check.txt, apps/cli/artifacts/policies-list.txt
---

Deny policies: a call matching a rule is refused whatever the approval mode. Approval modes decide whether to ask; a policy decides it never runs. Off by default.

## Use cases

1. **Never let an agent force-push**: a rule on `shell.run` matching `git push --force` refuses it even in full-access mode.
2. **Test a rule before saving it**: `mao policies check` says whether a given call would be refused.
