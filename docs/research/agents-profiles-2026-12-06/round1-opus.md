OUGABOUGA

**SHOWCASE**

1. **Products to copy**
   1. **opencode agents**: the closest fit. Each agent has `model`, `prompt` and `mode` (primary or subagent), plus a `permission` block that sets edit/bash/webfetch to allow, ask or deny, with glob rules on bash commands (`"git push*": deny`). Copy the permission grammar and the primary/subagent split.
   2. **Claude Code subagents**: one markdown file per agent. Frontmatter holds `name`, `description`, a `tools` allowlist and `model` (alias or `inherit`); the body is the standing instructions. Allow/deny rules live in `settings.json`, separate from the agent. Copy the portable file format and the explicit `inherit`.
   3. **Zed profiles**: Write, Ask and Minimal are named tool sets with their own picker. The model is chosen separately. Copy the idea that a tool policy is its own named object, independent of the model.
   4. **VS Code custom agents** (`.agent.md`): tools, model and **handoffs** (a button that passes the thread to the next agent). Copy handoffs, e.g. reviewer → executor.
2. **Tool policies are separate objects that agents reference.** One policy, such as "never push", gets reused by many agents. The agent stores `policyId` plus its own overrides. The composer picks the **agent** only. A small policy chip lets you narrow the policy for one thread, never widen it. Edit policies on the same page as the agent, with the policy shown inline.
3. **Engines go in Settings → Engines & Accounts.** That page shows each installed CLI with its version, path and sign-in state per account, plus a re-auth button. On the agent form, the engine is just a field. Remove engines from the agent list.
4. **No implicit default model.** Every agent stores an explicit model, or an explicit `inherit` that the UI shows as "inherits: X". On first run, detect the accounts that are signed in and ask once: "Pick a model for @assistant". Write the answer onto the agent.
5. **Model picker**: each entry is a **(account × model)** pair. Group by provider, then account (`OpenCode Go · work`, `OpenCode Go · perso`), with search across all providers. Show quota or rate-limit state per account. Add a pool option, "Claude · any account", that rotates through accounts. The fallback list is an ordered list of these entries, which you can drag to reorder and which may mix providers.
6. **Idea: policy replay.** When you edit a policy, run it against the tool calls from past threads and show which ones would now be refused, as a diff. You test the policy before you trust it.

**Verdict**

1. Agent = identity + model chain + `policyId`. Engine = an account-scoped runtime field.
2. Policies are reusable objects that you can test with replay. The composer picks only agents.
3. Every model choice is visible and explicit, and every model reference is account-qualified.
