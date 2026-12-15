---
readme: plugins/policies/README.md
recordings: plugins/policies/artifacts/policies-save.txt, plugins/policies/artifacts/policies-check.txt, plugins/policies/artifacts/policies-list.txt
---

Deny policies: a call matching a rule is refused whatever the approval mode. Approval modes decide whether to ask; a policy decides it never runs. Off by default.

## Use cases

1. **Never let an agent force-push**: a rule on `shell.run` matching `git push.*--force` refuses it even in full-access mode, and the agent reads the `reason` in the refusal.
2. **Test a rule before saving it**: `notre policies check <tool> --arguments '<json>'` says whether a given call would be refused, by which rule.
3. **Keep agents away from production**: a rule on `shell.run` matching `kubectl .*--context[= ]prod` refuses any agent command aimed at the production cluster, while staging stays open; the refusal tells the agent why.
4. **Keep a reviewed rule set in config**: `policies.rules` is read-only through the operations, so an agent cannot rewrite the rules that bind it; `notre policies save` and `policies.remove` are for a person only.

## Key settings

1. `policies.rules`: the rules themselves (`name`, `tool`, `match`, `reason`, `enabled`), changed in the configuration; `tool` takes operation ids and agent tool names with `*`.
2. `policies.exempt`: participant kinds the rules do not bind (default `['human']`): a person running a command is the one who sets policies.
