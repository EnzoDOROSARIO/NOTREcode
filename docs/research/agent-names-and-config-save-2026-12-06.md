# Agent names and the config save model (2026-12-06)

Two owner questions from 2026-12-06 evening, each run as `ask-rephrased` (neutral need, no mention of our design) then a
council (`ask-council`, seats through the official CLIs, read-only, from a folder outside the repository). Answers are
verbatim below; decisions are in [plans/work/multiplayer.md](../../plans/work/multiplayer.md) (names) and
[plans/work/portability.md](../../plans/work/portability.md) (save model).

## Seats

| Seat           | Route                                               | Q1 r1  | Q1 r2 | Q2 r1  | Q2 r2  |
| -------------- | --------------------------------------------------- | ------ | ----- | ------ | ------ |
| Claude Opus    | `claude -p --model claude-opus-5-5`                 | —      | 8/10  | —      | 7.5/10 |
| GPT Sol        | `codex exec -s read-only -m gpt-6.2-sol`            | —      | 9/10  | —      | 8/10   |
| DeepSeek Flash | `opencode run -m opencode/deepseek-v4.1-flash-free` | failed | —     | failed | —      |

Round 1 asked for references, not a score. Flash failed: the free tier answered "Free usage limit reached"; the
`opencode-go` login holds a key but `opencode models` lists no `opencode-go/*` model, and `secret_run` with
`opencode-go-alex` failed. Two providers sat both rounds.

## Facts on main (Q2), checked before the debate

1. A settings write goes to the installation file unless a scope is named: `config.set` input says "Default
   `installation`" ([contracts.ts:183-197](../../plugins/config/src/contracts.ts#L183-L197)) and the service applies it
   (`input.scope ?? (input.thread === undefined ? 'installation' : 'thread')`,
   [service.ts:330](../../plugins/config/src/service.ts#L330)). The web settings page calls `configSet { key, value }`
   with no scope ([config-component.ts:153](../../apps/web/src/web/views/config-component.ts#L153)).
2. Writable scopes are `installation`, `project`, `thread` ([contracts.ts:14](../../plugins/config/src/contracts.ts#L14));
   `profile` is a read source only ([contracts.ts:19](../../plugins/config/src/contracts.ts#L19)).
3. Plugin enable/disable writes the installation (default) or the project
   ([plugin-switch-contracts.ts:35, 174-195](../../packages/runtime/src/plugin-switch-contracts.ts#L174-L195)); the
   plugins page and Discover call `pluginsEnable { id }` with no scope
   ([plugin-manager-component.ts:238](../../apps/web/src/web/views/plugin-manager-component.ts#L238),
   [discover-component.ts:241](../../apps/web/src/web/views/discover-component.ts#L241)).
4. The active profile sits above the installation for every project-scoped key: installation, profile, project,
   thread ([resolve.ts:69-78](../../plugins/config/src/resolve.ts#L69-L78)), and an `override` setting takes the
   strongest layer with no note ([resolve.ts:107-110](../../plugins/config/src/resolve.ts#L107-L110)). So a change to a
   key the active profile sets lands in the installation file and the effective value does not move; the answer's
   `effective.source` says `profile` but `note` stays null ([service.ts:356-366](../../plugins/config/src/service.ts#L356-L366)).
   ⚠ inferred from the code, no test yet (slice S1 below adds it).
5. `notre profiles` is `profiles.list|get|diff|create|use|update|export|import|remove`
   ([profile-contracts.ts](../../plugins/config/src/profile-contracts.ts)). `profiles.update` edits description,
   composition, plugin switches and approval mode only (lines 207-246); arbitrary settings reach a profile only by
   `profiles.create` (from scratch, `extends`, `use`, or `fromCurrent`: switches and approvals, line 160) or by editing
   its file. `profiles.use` writes `profile.default` / `profile.projects` into the installation file (lines 184-205).
   Built-in profiles (`minimal`, `full`) cannot be edited (line 211).
6. Export/Import: `config.export` covers the installation and project file layers by default
   ([contracts.ts:290-308](../../plugins/config/src/contracts.ts#L290-L308)) and never the profile layer;
   `profiles.export` is a second document and share format (`notreprofile1.`, lines 248-265). `config.import` previews,
   then needs `apply` + `confirm` (lines 337-353).

## Facts on main (Q1)

1. Presence lists an agent run with `name: run.kind` (`agent.turn`)
   ([plugin.ts:323-340](../../plugins/presence/src/plugin.ts#L323-L340)); the chip maps any dotted name to `Agent` and
   draws initials, hence "AG" ([watching.js:17-21](../../plugins/presence/ui/watching.js#L17-L21)).
2. Each configured agent already has `id`, `name` (default agent: `notrecode`), `glyph` and `tone`
   ([settings.ts:168-187](../../plugins/agent-loop/src/settings.ts#L168-L187)), acts as participant `agent:<id>`, and a
   turn's run input names it (`TurnInput.agent`, [turn.ts:40-60](../../plugins/agent-loop/src/turn.ts#L40-L60)).
3. The timeline labels a non-default agent through `participants.resolve`, whose default name for `agent:<id>` is the
   bare id ([defaults.ts:47](../../plugins/participants/src/defaults.ts#L47)), so the configured name and glyph never
   show there either.

## Q1 Agent identity

### Round 1 prompt (neutral)

```text
Answer from knowledge only; do not run commands or edit files. Answer in at most 350 words.

Product need: a collaborative workspace where people and AI coding agents work together in shared conversation threads (like a chat channel per task). Several people can watch a thread at once, and AI agents join threads to do work. Each person runs their own installation on their own machine(s) and can invite others; agents may come from any participant's installation.

Agents are configured as named "profiles" (e.g. a default one, one tuned for reviews, one backed by a different model provider). Several agents of the same profile can run at once, in one thread or across threads; an agent can spawn helper sub-agents. An agent can stop and resume across turns and machines.

Everyone in a thread sees who is present (avatars with initials/glyphs) and can "follow" a participant (jump to what they are looking at/doing) and @-mention them.

Pain: today every agent shows up as the same generic "Agent" label with a generic two-letter avatar, so people cannot tell agents apart, cannot say which one to follow or mention, and the presence list feels anonymous.

Questions:
1. Which 2-4 products give non-human participants (bots, AI agents, CI runners, automations) the best identity: name, avatar, uniqueness? Why those?
2. Should an agent's display name be stable (same name across turns and threads, like a teammate) or per-run (unique each time)? How to disambiguate several concurrent instances of the same configured agent, sub-agents, and agents from another person's installation?
3. Generated names (random from a curated list like human names / butlers, or slugs like adjective-noun-123) vs user-configured names vs derived from the configuration's name: what works best and why?
4. One idea we would not think of.
```

### Round 1 — Claude Opus (verbatim)

```text
OUGABOUGA. Answer from memory only. Nothing checked.

## SHOWCASE

### A. Best identity for non-human participants

1. **Slack**: app avatars are rounded squares and people are circles, so you can tell kind by shape. Every app also gets an `APP` badge. A message can set its own name and icon while still showing "via ‹App›", so one app can speak as many personas.
2. **GitHub**: bot logins end in a `dependabot[bot]` suffix, get a bot badge, and use the app logo. Actions also record "on behalf of" a person. Name, kind and owner are always visible.
3. **Linear (agents)**: agents are workspace members. You can assign them, @-mention them, and see their status. They have their own name and avatar plus an agent badge. This is closest to the "teammate" model.
4. **Google Docs**: anonymous viewers become "Anonymous Otter" with a coloured animal. This is a good pattern for many short-lived instances that need to stay distinct.

### B. Stable vs per-run names

1. Use two layers: a stable **profile** name (the role, like a teammate) plus a per-session **instance** handle.
2. The instance handle stays the same across turns and machines. A resume continues the same instance, so it keeps its name.
3. Display it as `Reviewer · Otter`. In tight spots, show the profile glyph with the instance initial.
4. Sub-agents show their parent: `Otter › Wren`, with a small avatar attached to the parent's avatar.
5. Agents from another person's installation get an avatar ring in that owner's colour and the tooltip "Alice's Reviewer · Otter".
6. Mentions: `@otter` reaches that one instance. `@reviewer` reaches the role, which routes to a free instance or starts one.

### C. How to pick names

1. The **profile name** is set by the user. Only the user knows the role.
2. The **instance name** is generated from a curated list of animals or birds.
3. Keep the list to short, pronounceable words that are easy to @-mention, and make sure no two active names share a first letter. That keeps initials unique.
4. Avoid human names. People will mistake agents for colleagues, and human names suggest pronouns and gender.
5. Avoid `brave-otter-123`: nobody can say or remember it.
6. A name derived only from the profile fails as soon as two instances of the same profile run at once.

### D. One idea you might not think of

1. Compute the instance name from a hash of the session ID instead of assigning it. Every installation then gets the same name without coordinating. If two names clash in a thread, the newer one gets a short suffix.
2. Each avatar part carries one fact: shape = human or agent, glyph = profile, initial = instance, ring = owner. The presence list then works as a legend without extra text.
```

### Round 1 — GPT Sol (verbatim)

```text
OUGABOUGA

**SHOWCASE**

1. ⚠ **Three product patterns worth borrowing.** Slack gives bots names, avatars, and ordinary @mentions, so finding one feels like finding a teammate. GitHub pairs app avatars and recognizable bot accounts like `dependabot[bot]` with links to individual check runs. Linear lets people @mention named agents and delegate work to them, with a session tied to the issue. Examples are from knowledge.

2. → **Give each resumable agent a stable identity across turns, threads, and machines.** Runs have their own IDs. Each concurrent agent gets its own persistent name, such as `Review 1` or `Review 2`. Qualify collisions by owner and originating installation, as in `Review 2 · Maya / Studio`. Helpers get their own IDs and show their parent, as in `Review 2 / Tests 1`. Use a profile glyph and numbered badge in presence. Bind mentions and Follow to the agent ID so both survive a rename or move.

3. → **Default to the profile name, with an optional custom name.** `Review 2` tells newcomers which profile the agent uses. A team can name a recurring worker `Scout` when that name means something to them. Random butler names make people learn a mapping. Generated slugs are harder to say aloud. Keep the instance number stable across resumes.

4. → **Give each thread a role people can mention.** A human or agent can hold `@reviewer`. When they hand off the role, future mentions reach the new reviewer. Earlier mentions still point to whoever received them, and replies keep their original authors.
```

### Round 1 — DeepSeek Flash

```text

> build · deepseek-v4.1-flash-free
Error: Free usage limit reached. Connect a provider or subscribe to OpenCode Go to keep going, or switch models.
```

### Round 2 prompt (our default shown)

```text
Answer from knowledge only; do not run commands or edit files. Answer in at most 300 words. Round 2 of a council on how AI agents should be named in a shared multi-person/multi-agent thread workspace (presence avatars, follow, @-mention).

Round 1, two seats:
- Seat A: two layers, user-set profile name (role) + per-session generated instance handle from a curated animal/bird list (hash of session id, unique first letters), shown "Reviewer · Otter"; subagents "Otter › Wren"; other installation "Alice's Reviewer · Otter"; avoid human names and adjective-noun-123 slugs.
- Seat B: profile name by default, optional custom name; concurrent instances numbered "Review 1/2", stable across resumes; subagents "Review 2 / Tests 1"; other installation "Review 2 · Maya / Studio"; random butler names force learning a mapping; bind mention/follow to a stable id.

Facts of the product: each configured agent already has an id (e.g. default, didi, codex), an optional display name, an optional glyph (emoji/char) and a colour tone; it acts as a stable participant "agent:<id>" across turns and threads, and messages already show that name. Within one thread only one turn of a given agent runs at a time; several different agents can run at once; subagents are separate runs with a parent. Today presence ignores all this and shows "Agent" with an "AG" square.

Proposed default (the owner refuses "Agent"/"AG"):
1. Name = the agent's configured display name (fallback: its id, capitalised); avatar = its glyph, else initials of that name, in its tone colour; agents are 6px-radius squares, people circles.
2. Stable across turns, threads and machines: follow and @-mention target the agent participant, not the run.
3. Disambiguate only on collision in one thread: a subagent reads "Parent › Child" (child's own agent name), a same-named agent from another person's installation gets "· Bea" (owner) suffix; a numeric "2" only if still ambiguous. No generated names.
4. Generated names: rejected.

Questions: 1. What would you change in this default? 2. What from your own round-1 answer do you now drop or keep insisting on? 3. Score the default /10.
```

### Round 2 — Claude Opus (verbatim)

```text
OUGABOUGA. The default is good. The real hole: `agent:<id>` is not unique across machines.

**SHOWCASE**

A. What I would change
1. ⚠ **Owner-scope the identity.** Every installation has a `default`, and many have a `codex`. Make the participant key `agent:<owner>/<id>`, so follow and @-mention can't hit the wrong person's agent. "· Bea" only fixes what you see. The key must fix it too.
2. ⚠ **Better fallback name.** If no display name is set, "Default" says nothing. Fall back to the runtime or provider label ("Claude", "Codex") before the capitalised id.
3. ⚠ **Same-agent subagents.** "Review › Review" is noise. Show "Review › 1, 2" in start order, and keep each number until that run ends. Never renumber a run while it is still running.
4. ⚠ **Subagents sit under the parent.** In presence, show a subagent as a small chip under its parent's avatar, not as its own peer avatar. Following a subagent follows that run and ends when the run ends. The parent stays the lasting target.
5. ⚠ **Avatar collisions.** If no tone is set, derive it from a hash of the owner-scoped id. Two agents with the same initials and the same colour would otherwise look identical.
6. ⚠ **Owner always visible on hover.** Show the owner inline only on collision, but always in the tooltip and the mention picker. Being able to see whose agent it is is a trust and permission question, not just how it looks.

B. Round 1, drop or keep
1. Drop the generated animal handles from A. Real agents already have a name, glyph and tone, so a second layer means learning a mapping, which is B's argument.
2. Drop B's always-on "Review 1/2". There is only one turn per agent per thread, so numbers only matter for subagents and real collisions.
3. Keep: bind follow and mention to a stable id, never to a run. Keep "Parent › Child". Keep the owner suffix for agents from other installations.
4. Keep: no human names, no adjective-noun-123 slugs.

C. Score: **8/10.** It loses 2 points for the unscoped id and the "Default" fallback. Fix both and it's a 9.

**FEEDBACK NEEDED**
1. Can a person follow or @-mention someone else's agent at all, or only see it? This decides whether the owner-scoped key also needs a permission check.
```

### Round 2 — GPT Sol (verbatim)

```text
OUGABOUGA

**SHOWCASE**

1. **Change three details.** If `agent:<id>` is local to an installation, use a unique profile ID that syncs across machines. Two people can both configure `codex`. Resolve name collisions against the thread roster, including idle participants. Use the same qualified name in presence and the mention picker, and keep any numeric suffix stable within the thread. Show `Parent › Child` whenever a child run is visible. Give it follow and @-mention actions only when it has an addressable profile.
2. **Round 1.** Drop animal handles and routine instance numbering. One active turn per profile removes the need for either. Keep parent and owner cues, and bind follow and @-mention to the profile ID so renames preserve both.
3. **9/10.** Presence uses the names people already see on messages. The remaining point is for making cross-installation identity and subagent actions explicit.
```

### Q1 decision

1. **Name = the agent's configured name**, falling back to its id; **avatar = its glyph**, else the initials of that
   name, in its tone; agents stay 6 px squares, people circles. Never `Agent`, never `AG`. (Both seats.)
2. **Stable per agent, not per run**: the same name in every turn and thread. Follow and @-mention bind to the agent
   participant (both seats); slice 1 keeps today's run follow and only renames, the move to agent-bound follow is a row.
3. **Disambiguate only on collision in one thread**: a subagent reads `Parent › Child`; a same-named agent of another
   installation gets `· <owner>`; a number only if still ambiguous, stable for the run (Opus: number same-agent
   subagents in start order). No generated names, no routine numbering (both seats dropped their round-1 variants).
4. Open, recorded as a row: `agent:<id>` is local to an installation (Opus, Sol): cross-installation follow/mention
   needs an owner-scoped id; Opus also wants the owner always in the tooltip and a runtime label ("Claude", "Codex")
   before the bare id as fallback.

## Q2 Config save model

### Round 1 prompt (neutral)

```text
Answer from knowledge only; do not run commands or edit files. Answer in at most 350 words.

Product need: a developer tool (coding/agent harness) with a lot of configuration: settings, enabled plugins, model accounts, per-plugin options. Configuration has layers: built-in defaults, a per-machine installation layer, named "profiles" a user can switch between (e.g. work, personal, experiment), and per-project overrides. Configuration can be exported to a file and imported elsewhere, and the user can always see what differs from defaults. Changes take effect live (hot reload) and can be made from a settings UI, a CLI, an AI agent, or by editing files.

Question from the owner: when I change a setting or enable a plugin while a profile is active, should that change auto-save into the active profile? Or should changes stay as an unsaved draft that I explicitly save onto the profile (or save as a new profile / discard)? Where should a change land by default: the profile, the machine, or the project?

Pain: people experiment ("let me try this plugin") and later don't know whether they polluted their curated profile, or they switch profiles and lose a tweak they thought was kept.

Questions:
1. Which 2-4 products handle profiles + settings changes best (consider VS Code profiles and Settings Sync, JetBrains, Chrome/Arc profiles, Figma, Raycast, Firefox, Git config, game launchers, DAWs, others)? Why?
2. Auto-save into the active profile vs draft + explicit save: which, and when does each fit? What does each of those products do?
3. How should the target of a change (profile vs machine vs project) be shown and chosen, without a dialog on every toggle?
4. One idea we would not think of.
```

### Round 1 — Claude Opus (verbatim)

```text
OUGABOUGA

**SHOWCASE**

**A. Best products**

1. ⚠ **Git config.** It has three scopes (system, global, local), and `--show-origin --show-scope` tells you which file each value came from. Copy that idea: every setting shows where it came from.
2. ⚠ **VS Code.** Profiles auto-save. The settings editor has User and Workspace tabs, marks modified settings, and lets one setting apply to all profiles. Its scope is always visible. Its weak spot is your exact pain: experiments quietly change the profile.
3. ⚠ **JetBrains schemes** (keymaps, color schemes). You can't edit a built-in scheme. Editing one forces you to duplicate it first. Settings are split into IDE and Project scopes, and the dialog has Apply and Cancel, so changes start as a draft.
4. ⚠ **DAW and synth presets** (Ableton, Serum, Logic). Changes apply live and the preset name gets a `*`. You then choose Save, Save As or Revert, and many have A/B compare. This is the best fit for "let me try this."

**B. Auto-save vs draft**

1. Auto-save suits throwaway or uncurated profiles (Chrome, VS Code, Raycast).
2. Draft suits curated presets (DAWs, JetBrains schemes).
3. Recommendation: changes apply live and are saved to disk right away, but into a **draft overlay attached to each profile**, not the profile itself. A restart or profile switch never loses it. The profile shows `work • 3 changes`, with Save, Save as new, Revert and Diff.
4. Profiles get a curated/locked flag. Locked profiles get the draft. Unlocked ones auto-save, VS Code-style.

**C. Choosing the target without a dialog**

1. Default target is the layer that currently supplies the value. If nothing does, use the setting's natural scope from its schema: credentials and paths go to the machine, repo-specific settings to the project, everything else to the profile.
2. Each setting gets a small origin chip (`profile:work`, `machine`, `project`, `default`). Click it to move the value to another layer.
3. A sticky scope selector sits at the top of the settings UI, like VS Code's tabs.
4. The CLI echoes where the change landed: `→ draft of work`. It takes `--profile`, `--machine` and `--project` flags.
5. AI agent changes always go to the draft, with a summary of what changed.

**D. Idea you might not think of**

1. **Trials that expire.** "Enable plugin for this session / 1 day," then it reverts automatically and asks "keep it?"
2. **Carry-over on switch.** "2 draft tweaks in work. Bring them to personal?" That fixes losing a tweak when you switch profiles.
3. **Promotion nudges.** A draft change that has survived 14 days prompts "promote to profile?"

**FEEDBACK NEEDED**

1. Should agent-made changes ever skip the draft, for example when the user explicitly asked for them?
2. Do imported profiles arrive locked by default?
```

### Round 1 — GPT Sol (verbatim)

```text
OUGABOUGA

**SHOWCASE**

1. → **Autosave ordinary edits to the active profile.** Give experiments an explicit entry point. Put **Try** beside **Enable** for plugins and offer **Start experiment** in settings. Apply draft changes live, show when a draft is active, and park it when the user switches profiles. Keep it recoverable after restart. Offer **Save to Work**, **Save as new profile**, and **Discard**.

2. ⚠ **VS Code** is the closest precedent. Profile settings and extensions save as you go. Workspace settings have their own tab, Temporary Profiles support experiments, and Settings Sync carries saved profiles across machines.

3. ⚠ **Chrome** gets identity right. Profile preferences and extensions persist as you work. The toolbar avatar gives users a persistent cue about which profile they’re changing.

4. ⚠ **Git** gets provenance right. Config writes default to the repository. Scope flags pick the destination, and `--show-origin` with `--show-scope` shows where a value came from.

5. ⚠ **Ableton Live** shows where explicit save fits. Device tweaks affect the open Set. Saving a reusable device preset is a deliberate action, so users can curate presets independently of everyday edits.

6. → **Show the destination before editing.** Use a persistent **Saving to Work ▾** selector. Default portable preferences, plugin enablement, and model account selection to **Profile**. Put installs, local paths, and credentials on **Machine**. Use **Project** when the user selects it or opens project settings. In the diff view, show the winning layer when it masks an edit. The CLI accepts a scope flag and reports the destination. Agents use drafts for exploratory changes. Direct file edits inherit the file’s scope.

7. → **Let users make an edit temporary after the fact.** Add **Make temporary** to recent changes. If the saved override is still as that edit left it, restore the previous override and move the tweak into a live draft in one action.
```

### Round 1 — DeepSeek Flash

```text

> build · deepseek-v4.1-flash-free
Error: Free usage limit reached. Connect a provider or subscribe to OpenCode Go to keep going, or switch models.
```

### Round 2 prompt (facts and our default shown)

```text
Answer from knowledge only; do not run commands or edit files. Answer in at most 300 words. Round 2 of a council on whether settings changes auto-save to the active profile in a developer harness with layers default < installation(machine) < active profile < project < thread.

Round 1, two seats:
- Seat A: changes apply live and save at once, but into a per-profile draft overlay ("work • 3 changes", Save / Save as new / Revert / Diff); curated profiles get the draft, uncurated auto-save; origin chip per setting; default target = layer that supplies the value, else the key's natural scope; trials that expire; carry-over on profile switch.
- Seat B: autosave ordinary edits to the active profile; experiments are explicit (Try next to Enable, Start experiment) as a live, parked draft with Save to Work / Save as new / Discard; persistent "Saving to Work ▾" selector; machine-only things (installs, paths, credentials) go to machine; "Make temporary" after the fact.

Facts found in the product today: every settings write and plugin enable/disable defaults to the installation (machine) file; a profile is never a write target of the settings UI/CLI (profiles can only be created from current switches, or edited for plugin switches, approval mode, composition, description); because the profile layer sits above the installation, a change to a key the active profile sets is written to the machine file and silently masked; config export covers installation+project only, profile export is a second format. Built-in profiles (minimal, full) are read-only.

Proposed default:
1. Auto-save, live, no draft by default (VS Code/Chrome model). Target = the active profile for keys a profile may carry, when a user profile is active; machine-only keys (paths, ports, accounts, installs) stay on the machine; project only when chosen.
2. Built-in profile active → writes go to machine; first write offers "save as a new profile" once (not a modal per toggle).
3. One persistent "Saving to: work ▾" chip in settings and the plugins page; the CLI echoes the target; every setting shows its origin and a write that a stronger layer masks says so with the fix.
4. Experiments: opt-in "Try" for a plugin/setting = session-only overlay, reverts on restart with "keep it?". No general draft mode.

Questions: 1. What would you change? 2. What from your round-1 answer do you drop or keep insisting on? 3. Score /10.
```

### Round 2 — Claude Opus (verbatim)

```text
OUGABOUGA

**SHOWCASE**

**A. Changes**
1. ⚠ Fix the target rule. "Profile for any key a profile may carry" quietly bloats the profile. If a user sets the theme in `work` and then switches to `personal`, the theme is gone and that feels like a bug. Use two rules instead:
   1. If a layer already sets the key, write to that layer (my round-1 rule).
   2. If no layer sets it, use the key's natural scope. Model, approval mode, plugins and composition go to the profile. Theme, keybindings, paths and accounts go to the machine.
2. ⚠ Masking can come from project and thread too, not only from profile over machine. The origin chip has to cover all five layers. A masked write should name the layer that wins and offer "write there instead".
3. ⚠ "Try" should write to the thread layer, which already exists, not to a session overlay. A session is unclear when several threads run at once. "Keep it?" then promotes the value to the target from rule 1.
4. ⚠ With no draft, people need undo. Add a per-layer change log with "Undo last" and "Reset to the profile's saved state". The CLI also needs `--scope` for scripts.
5. ⚠ Unify export so one format covers machine, profile and project. Today profile export is a second format, so autosaved profile edits don't travel with config export.
6. ⚠ Migration: report once on machine-file values that the active profile already masks. Today those edits are silently lost.
7. ✓ Built-in profile behaviour (write to machine, offer "save as new" once) is good. Rename the offer to "Duplicate & edit".

**B. My round-1 answer**
1. Drop: the per-profile draft overlay with Save / Revert / Diff. Autosave plus undo plus Try covers it more simply.
2. Drop: auto-saving only some profiles depending on curated vs uncurated.
3. Keep: the origin chip on every setting, the supplying-layer target, and trials that expire (now on the thread layer).
4. Keep: when switching profiles, offer "bring these N changes along?". Prompt only when unsaved Try values exist.

**C. Score**
1. 7.5/10. The direction is right and it closes the silent-mask bug. Points lost for profile bloat, the incomplete masking coverage, and no undo.

**FEEDBACK NEEDED**
1. Who owns the per-key "natural scope" list: a key-schema field or a hand-kept table? Needs a decision before rule A1.2 can be built.
```

### Round 2 — GPT Sol (verbatim)

```text
OUGABOUGA

**SHOWCASE**

1. → **Fork built-ins on the first profile edit.** Offer **Create profile and save** inline. Base the new profile on Minimal or Full, apply the edit, and activate it. A machine fallback can change defaults for other profiles while the active built-in masks the edit. Keep automatic machine routing for machine-only keys and show **Machine** on those controls.

2. → **Show masking before the write.** “Saving to Work. Project still controls the effective value.” Let users deliberately save the profile value, and offer **Edit project override** where writable.

3. → **Make profile saves portable and scriptable.** Round-trip user profiles and the active selection in full config export and import. Ship `--scope machine` before changing the CLI default so existing scripts can pin their destination.

4. → **Offer Keep while Try is live.** Name the destination, for example **Keep in Work**. Show which value will take effect once the trial ends, especially if a project or thread override will take over. Restart clears the trial.

5. → **Round 1.** Keep A’s origin chips and expiring trials. Keep B’s autosave, persistent target picker, and explicit Try. Drop A’s curated drafts, origin-based routing, and carry-over on profile switch. Drop B’s retroactive **Make temporary**.

6. ★ **8/10 as proposed.**
```

### Q2 decision

1. **Autosave, live, no draft** (VS Code / Chrome profiles). Both seats dropped their round-1 draft overlays.
2. **Target**: the layer that already sets the key (so the change is the one that wins), else the key's declared
   natural scope: portable keys (model, approvals, plugin switches, agent settings) to the active user profile;
   machine keys (paths, ports, accounts, installs, theme and keybindings per Opus) to the installation; project only
   when chosen. Disagreement kept: Sol routes every portable key to the active profile; Opus warns that bloats the
   profile and loses a theme on switch. The scope list is a field of the setting's schema, not a hand table (Opus's
   open question).
3. **Built-in profile active**: machine keys still go to the machine; a portable write offers **Create profile and
   save** inline once (Sol: fork it, apply, activate), never a modal per toggle.
4. **Show the target and masking before the write**: one "Saving to <profile> ▾" picker on the settings and plugins
   pages, an origin chip per setting over all five layers, and a masked write names the winning layer with "write
   there instead" (both seats). The CLI echoes the target and gains `--scope machine|profile|project` first.
5. **Undo instead of drafts**: a per-layer change log with "Undo last" (Opus).
6. **Try** (session/thread trial with "Keep in <profile>?") is `CANDIDATE`: Opus wants the thread layer, Sol a
   session overlay cleared on restart.
7. **Portable**: full config export/import round-trips user profiles and the active selection (Sol, Opus); joins
   portability R5/R8.
