---
readme: plugins/agent-presets/README.md
recordings: plugins/agent-presets/artifacts/presets-cli.txt
---

Named agent roles as data: a preset gives a thread a role prompt, a model, a tool policy and limits that can only be stricter (approvals, steps). Pick one per thread, or set a default for the installation. A thread without a preset runs exactly as before.

## Use cases

1. **Review without risk**: pick the built-in `reviewer` preset on a thread; the agent gets read-only tools, asks before any change and answers with findings ranked by impact.
2. **Plan first**: pick `planner`; the agent explores with read-only tools for at most 30 steps and answers with a plan.
3. **Share a team role**: commit `.notrecode/agents/release.json` in the repository; once the project is trusted, everyone can run `notre presets set release <thread>`, and a person's own `~/.notrecode/agents/release.json` still wins on their machine.
4. **Keep agents in their lane**: an agent may switch its own thread only to a preset that is not looser; anything else waits for a person to approve.

## Key settings

1. `agent-presets.preset`: the preset threads run with. Set per thread (`notre presets set <id> <thread>`; `none` opts a thread out of the default, `inherit` follows it again) or for the whole installation (`notre presets set <id>`); unset leaves every agent as configured.
