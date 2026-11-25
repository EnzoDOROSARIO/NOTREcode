# @maocode/policies

Deny policies: a call that matches a rule is refused, whatever the approval mode says. Approval modes decide whether a call may run or must ask; a policy decides it never runs. Ported from [`@dshfiles/policies`](https://github.com/astahmer/dshfiles/tree/main/plugins/%40dshfiles/policies) 0.1.0 (MIT) with the [migrate-dsh-plugin](../../.agents/skills/migrate-dsh-plugin/SKILL.md) skill ([plans/22-dsh-ports.md](../../plans/22-dsh-ports.md) #1).

## Operations

| Operation         | Kind                  | CLI (generated)                                                                     | What it does                                                                                                                            |
| ----------------- | --------------------- | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `policies.list`   | query                 | `mao policies list`                                                                 | Every rule: covered operation/tool, input pattern, reason, on/off, `config` or `saved`.                                                 |
| `policies.check`  | query                 | `mao policies check <tool> [--arguments <json>]`                                    | Dry run: would a call of this operation (or agent tool name) with this input be denied, by which rule.                                  |
| `policies.save`   | mutation              | `mao policies save <name> --tool <glob> [--match <regex>] [--reason …] [--enabled]` | Adds or replaces a saved rule. **Only a person**: an agent call fails `PolicyChangeDenied`. A pattern that does not compile is refused. |
| `policies.remove` | mutation, destructive | `mao policies remove <name> --confirm`                                              | Deletes a saved rule (person only).                                                                                                     |

Each is an agent tool, an MCP tool, a `mao` command and a palette action from one `exposeTools` declaration. Recorded output: [apps/cli/artifacts/policies-*.txt](../../apps/cli/artifacts/) (`dsh-ports-enable`, `policies-save`, `policies-list`, `policies-check`).

## Rules

| Field     | Meaning                                                                                                                                              |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`    | Shown in the refusal (“no force push”); a saved rule's key.                                                                                          |
| `tool`    | Operation id or agent tool name; `*` matches any run of characters (`shell.run`, `shell_*`, `mcp.*`, `*`). `demo.*` also covers the tool `demo_run`. |
| `match`   | Regular expression over the call's input as JSON (`git push.*--force`); empty denies every call of the tool.                                         |
| `reason`  | Why; the agent reads it in the refusal.                                                                                                              |
| `enabled` | Off keeps the rule without applying it.                                                                                                              |

## Configuration (`plugins.builtin.policies.config`)

| Key      | Default     | Meaning                                                                                          |
| -------- | ----------- | ------------------------------------------------------------------------------------------------ |
| `rules`  | `[]`        | Installation rules (read-only through operations: change them in the configuration).             |
| `exempt` | `['human']` | Participant kinds policies do not bind: a person running a command is the one who sets policies. |

The built-in entry is **off by default** (`mao plugins enable policies`): an `admit` guard on every operation means no operation compiles to its bare implementation while it is on (AGENTS.md "the fast path stays fast"), and nothing should pay that before it has a rule.

## Design decisions and deltas from upstream

1. **One `admit` on every operation** (`contributeEach`, all operations but `policies.list` / `policies.check`), not a hook on "tool calls": maocode has no separate tool-call seam, and an admit covers agent tools, MCP callers, generated commands and code-mode inner calls alike. Verdicts combine Deny > Ask > Allow, so no approval lets a denied call through (DSH's "monotonic guard").
2. **Fail closed**, as upstream: a configured pattern that does not compile denies every call of its tool. Saved patterns are checked at save time instead (`PolicyPatternInvalid` with the fix).
3. **Rules a person can edit from every channel.** Upstream had no write tool ("a rule the agent could lift would not bind it") and edited the settings page. Here `policies.save` / `policies.remove` exist on every channel but refuse non-person callers; configuration rules stay read-only.
4. **Cross-process**: saved rules are cached and reloaded when SQLite's `PRAGMA data_version` changes, so a `mao policies save` in another process applies to the running server's next call (tested with two kernels on one file).
5. Rules name **maocode** operation ids or tool names; DSH names (`bash`, `apply_patch`) do not exist here: write `shell.run`, `fs.applyPatch`.
6. Refusal text points at `mao policies list` instead of DSH Settings, and keeps upstream's "no approval or retry can allow this call".

## Tests

`pnpm exec vitest run --project unit plugins/policies` (4): a matching agent call is `OperationDenied` even under an approval `Ask`, a non-matching one still asks, a person is exempt, `policies.check` by operation id and by tool name, disabled rules ignored; fail-closed pattern; person-only save/remove, invalid pattern refused, a rule saved by a second kernel on the same file applies in the first; tool-schema shape. Mutation check: with the guard's `select` returning false, 3 of 4 tests fail (`expected 'ApprovalRequired' to equal 'OperationDenied'`). The compat coexistence test ([plugins/dsh-compat/test/native-ports.test.ts](../dsh-compat/test/native-ports.test.ts)) shows a native rule binding the imported `dsh-policies.*` tools.

## Provenance

`src/rules.ts` ports `src/policies.ts` (glob, pattern cache, fail-closed match, refusal); `src/contracts.ts` ports the rule fields of `src/settings.ts` and the two API methods of `src/api.ts`. MIT, `@dshfiles/policies` 0.1.0, astahmer/dshfiles. The same package still imports unmodified through [dsh-compat](../dsh-compat/README.md) as `dsh-policies.*`.
