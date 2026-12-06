1. Best models: **opencode agents**—copy the explicit agent object (name, prompt, model, tools, primary/subagent) but keep engine binding separate. **Claude Code subagents**—copy named markdown agents, descriptions, per-agent tool allowlist, optional model. **VS Code chat modes**—copy a composer-visible agent/mode picker with instructions/tools/model, but split reusable tool policies out. **Continue**—copy the provider/account/model catalog and named model roles/fallbacks. Avoid making Cursor/Windsurf modes the core abstraction; they conflate engine, model, and policy.

2. Make tool policies **separate reusable objects** referenced by agent profiles, with optional per-thread override. The composer picks an **agent**, not a policy; show the resolved policy summary and an advanced override.

3. Put engines in **Settings → Integrations/Engines**: installed CLIs, versions, sign-in state, health, capabilities, and account pools. Do not list engines as agents or composer choices; show only the resolved engine binding on an agent/turn.

4. **No implicit default model.** First-run agent creation must require an explicit model choice, or a visible “inherit engine default” binding. If unbound, warn/block and link to model selection. Never hide a fallback default.

5. Use a unified catalog grouped **Provider → Model**, deduped by model ID, with account badges, availability, and rate-limit state. A fallback entry should be **(model, account selector: any/specific/pool)** so the same model can retry across accounts. Add search and manual model IDs; filter by selected engine/account, not one provider’s short list.

6. Idea: **policy replay/simulation**—before saving an agent, replay recent tool-call traces against its policy to show what would now be allowed/blocked, with diffs.

Verdict: Separate identity, execution, and permissions into three libraries.  
Composer should pick an agent, then show resolved engine/model/fallbacks/policy.  
Never hide defaults; make every turn’s effective config inspectable.
