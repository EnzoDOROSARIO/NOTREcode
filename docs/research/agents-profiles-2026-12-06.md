# Agent profiles, harnesses and models (owner round 51), 2026-12-06

The owner, looking at his own install:

1. "Why are harnesses showing as Agents?" The Agents panel listed notrecode and didi beside vibe, pi, opencode, copilot,
   commandcode, codex and claude-code: the CLI runtimes `agent-runtimes` registers.
2. "These tool profiles should just be agent profiles (or All tools)." The composer's tools picker listed Designer,
   Drawer, Executor… with no place to edit them, and hovering shifted the popover.
3. "+ Add a fallback" offered only Mistral models; he wanted OpenCode Go Mathias first and Alex second.
4. "Why do we have a default model at all, and why can't I even see it?" The default agent read "The harness default
   model".

## Facts on main (before)

| Fact                                                                                                 | Where                                                                                                   |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| An external runtime adds itself to `agents.list` and serves `agent.run` keyed on its id              | `plugins/agent-runtimes/src/plugin.ts:372-409` (impl `match: { keys: [definition.id] }`, list finalize) |
| The panel listed those rows read-only as "CLI agents"                                                | `plugins/agents/src/ui/agents.ts` `cliRow`, `Loaded` splitting `external`                               |
| Designer, Executor… are agent presets (tool policy + role prompt)                                    | `plugins/agent-presets/src/builtin-presets.ts:99-210`                                                   |
| The composer picker listed presets; its details block had `minHeight: 64px`                          | `plugins/agent-presets/src/ui/tools.ts:228`                                                             |
| An agent with no model ran on `agent-loop.defaultModel`; `modelPinned` hid it in the panel           | `plugins/agent-loop/src/settings.ts:177-179`, `plugins/agents/src/ui/agents.ts:116,1245`                |
| The fallback menu read `models.list` ids with `available`                                            | `plugins/agents/src/ui/agents.ts:234-236`                                                               |
| The OpenCode Go provider listed one hand row (`deepseek-v4.1-flash`) of a 44-row plan                | `plugins/models/src/opencode-go.ts:17`, `plugins/models/src/catalog-snapshot.ts` (`opencode-go/*`)      |
| On the owner's install: `defaultModel` = `opencode-go/deepseek-v4.1-flash`, `defaultAgent` = `codex` | `notre config get` (read-only)                                                                          |
| An API-key account read "API key" as its kind in Settings and the picker's group titles              | `plugins/ai-accounts/src/ui/parts.ts:47-54,211`, `apps/web/src/web/views/picker.ts:173`                 |

## Round 1 (neutral, no notrecode names)

Prompt: [round1-prompt.txt](agents-profiles-2026-12-06/round1-prompt.txt). Answers verbatim:
[Opus](agents-profiles-2026-12-06/round1-opus.md), [Sol](agents-profiles-2026-12-06/round1-sol.md),
[Flash](agents-profiles-2026-12-06/round1-flash.md).

| Question                  | Opus                                                                        | Sol                                               | Flash                                               |
| ------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------- | --------------------------------------------------- |
| Products                  | opencode agents, Claude Code subagents, Zed profiles, VS Code custom agents | opencode, VS Code custom agents, Zed ACP registry | opencode, Claude Code, VS Code chat modes, Continue |
| Tool policy               | Reusable object the agent references                                        | A field of the agent profile                      | Reusable object the agent references                |
| Composer picks            | The agent                                                                   | The agent                                         | The agent                                           |
| Engines                   | Settings › Engines & Accounts                                               | Settings › Engines                                | Settings › Integrations/Engines                     |
| Implicit default model    | No; explicit or a visible inherit                                           | No; preselect a compatible one, save it           | No; never hide a fallback default                   |
| Fallbacks across accounts | (account × model) rows, grouped, searchable                                 | Exact engine + account + model per route          | (model, account) per route, searchable              |

Decision (lead, 2026-12-06): profiles reference the reusable policy object (Opus, Flash) through a Policy field (Sol's
"on the profile" in the editor); harnesses live in Settings; no invisible default model; fallbacks by account.

## What was built, and from where

| Element                       | Taken from                                             | notrecode now                                                                                  |
| ----------------------------- | ------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| Profile names its engine      | opencode agents, Claude Code subagents (`model` field) | `agent-loop.agents[].harness`; the loop hands the turn to that runtime                         |
| Engines out of the agent list | Zed external agents, all three seats                   | one Harnesses row at the end of the list, opening Settings › Harnesses                         |
| Roles as profiles + policy    | opencode agents (`permission`), VS Code custom agents  | `roleProfiles` beside `didi`, each naming the preset of its id as its Policy                   |
| Composer picks a profile      | all three seats; DSH model picker grammar (round 37)   | the menu lists profiles, the details show the policy, `page.picker.agent` applies the pick     |
| Fixed details height          | Raycast list detail                                    | 96 px details area; a browser check asserts no height change between a long and a short row    |
| Fallbacks by account          | DSH model picker groups, project picker search box     | searchable Combobox, one group per account in the main picker's provider order                 |
| Plan catalog                  | models.dev (the bundled snapshot)                      | a plan provider's listed key adds every priced snapshot row of the plan                        |
| No invisible default          | all three seats                                        | @default's model is `agent-loop.defaultModel`, shown and saved there; other agents name theirs |
| Product names for accounts    | the owner                                              | `AccountNames.product`: "OpenCode Go", never "API key" for a known provider                    |

## Visual council

Pairs (ours shuffled A/B against DSH's agents directory and DSH's model picker as notrecode ports it): `p1` panel 1280,
`p2` panel 390, `p3` fallback 1280, `p4` fallback 390, `p5` composer 1280, `p6` composer 390. Contact sheets:
`apps/web/artifacts/r51-agents/sheet-*.png`.

Our side's score per seat (round 2 re-asked p3 and p4 after the account headings got a rule and a weight, and the phone
menu the full width):

| Pair             | Opus r1 | Sol r1 | Flash r1 | Opus r2 | Sol r2 | Flash r2 | Median (latest) |
| ---------------- | ------- | ------ | -------- | ------- | ------ | -------- | --------------- |
| p1 panel 1280    | 6       | 8      | 8        |         |        |          | 8               |
| p2 panel 390     | 8       | 8      | 8.5      |         |        |          | 8               |
| p3 fallback 1280 | 5       | 5      | 8.5      | 4       | 8      | 7        | 7               |
| p4 fallback 390  | 5       | 5      | 7        | 5       | 8      | 7        | 7               |
| p5 composer 1280 | 8       | 9      | 9        |         |        |          | 9               |
| p6 composer 390  | 8       | 7      | 9        |         |        |          | 8               |

Median of every latest score: 8. Left deliberately: the fallback menu stays a one-pick searchable list (Opus asks for the
main picker's search-and-details split and a phone bottom sheet; the details pane is the main picker's, and a sheet built
on the kit Combobox closed on open in the phone capture, so it waits for the shared picker sheet). Opus also asks the
desktop directory to open an editor instead of the "Pick an agent" placeholder; that state predates this round.

## Gaps left, with their reason

1. A profile on an external harness runs on the CLI's own model and login: its notrecode routes and brief do not reach the
   CLI yet (the CLI catalog read is a process start; the picker already offers CLI models per account).
2. The owner's `defaultAgent: codex` keeps working as before (the runtime serves its own id); turning it into
   "@default on the codex harness" needs a config migration step nobody runs yet.
3. Live `/models` reads per OpenCode Go key: the bundled models.dev rows stand in (`models.catalog.refresh` updates them).
4. Setup does not yet write the first usable model when an account is added; the default agent shows "Pick a model" until
   `defaultModel` is set (setup's existing model step sets it).
5. The Policy field picks a preset; editing a preset's own rules has no editor yet (CLI and config only).
