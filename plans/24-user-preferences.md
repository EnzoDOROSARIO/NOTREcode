# 24 — The user's software preferences, and what notrecode does about them

Survey date 2026-11-25. Question (user): "check my dshfiles config and basically see how I prefer my software. Replicate
worthwhile bits on notre if it makes sense."

Read-only survey of the machine, then a decision per preference: **default** (applies to every installation, always a
small config default with a test), **alex profile** (one person's setup: the shared settings live in
`.notrecode/profiles/alex.json`, and the accounts in the personal `~/.notrecode/profiles/alex.json` layered over it by name),
**handoff** (a surface another agent owns: the web shell or the TUI), **VISION** (no such feature yet; one plain line),
or **skip** (with the reason).

Nothing here was copied from a credential file: `~/.dsh/.credentials.yaml`, `~/.dsh/profiles/web/ai-accounts.json` and
`~/.dsh/storages/` were never opened. Secrets appear only as references (`secret:brave-api-key`, `secret:DSH_JEV_MEMORY`,
`secret:DSH_JEV_BACKLOG`), never as values.

## Sources

1. `~/.dsh/profiles/web/cordis.patch.yml` and `cordis.yml` — the live DSH web profile: every row the user configures.
2. `~/.dsh/profiles/{adelph,desktop,headless,probe,rescue,scratch-jj,vanilla,web}` — names only, all the same shape.
3. `~/dev/dshfiles/profiles/web/package.json` — 106 `@dshfiles` plugin rows and the bundle list.
4. `~/dev/dshfiles/plugins/@dshfiles/*/README.md` — what a DSH plugin does, when the setting name was not self-explanatory.
5. `~/dev/agents/AGENTS.md` (= `~/.dsh/AGENTS.md` through Nix) — how the user wants an agent to work.
6. `~/.config/nixfiles/modules/{terminal,zed,shell-interactive,coding,dsh}.nix` + `assets/zed/{settings.jsonc,keymap.json}`
   — editor and terminal configuration.

## 1. Agent loop and the model

| #   | Preference                                                                                                | Evidence                                                  | notrecode setting / feature                                                       | Verdict               | Why                                                                                                                                                                                                                                         |
| --- | --------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | --------------------------------------------------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Default model `opencode-go-alex / deepseek-v4.1-flash` at reasoning effort `high`                         | `cordis.patch.yml` row `agent-default-model`              | `agent-loop.defaultModel` + per-model effort                                      | alex profile          | One person's route, and an account alias is not shareable; `notre setup` still recommends the cheapest model first                                                                                                                          |
| 2   | Compaction prunes tool results only past **8 KB** (`thresholdChars: 8192`, head 4096 / tail 1024)         | row `tool-result-pruner`                                  | `agent-loop.compaction.pruneMinChars`, default **2 000** → **8 192**              | **default ✓ applied** | Same knob, same meaning; a 2 KB floor looked more aggressive than the user's own tuned value and threw away readable file reads and test output. Test: `plugins/agent-loop/test/compaction.test.ts` "keeps a five-kilobyte old tool result" |
| 3   | Pruning keeps the first 4 KB and last 1 KB of a long result instead of dropping it whole                  | row `tool-result-pruner` (`headChars`, `tailChars`)       | none: notrecode replaces a pruned result with a marker                            | VISION                | Worth having; not a default change (new behavior)                                                                                                                                                                                           |
| 4   | Compaction summary budget `maxTokens: 8192`, and a checkpoint keeps the **names of the skills it loaded** | rows `dshfiles-context-compaction`                        | none: notrecode has no summary budget, and compaction drops loaded skills         | VISION                | The measured DSH win (37–100 % of skills still known after a checkpoint vs 11–34 %)                                                                                                                                                         |
| 5   | A question stays answerable while the agent works (`ask-user` timed mode, 300 s)                          | row `tool-ask-user` (`mode: timed`, `timeout: 300`)       | `inbox` questions: `defaultTimeoutSeconds` (default 1 800 s)                      | alex profile          | 300 s is deliberate for one impatient user; a 30 min default is the safer one for everybody else                                                                                                                                            |
| 6   | A running subagent cannot be interrupted (`interrupt: false`)                                             | row `tool-subagent-control`                               | `agent.delegate` / `agents.children`                                              | skip                  | notrecode has no "interrupt a child" switch yet; nothing to configure                                                                                                                                                                       |
| 7   | Child agents pick their model from an allowlist (6 routes)                                                | rows `subagent-model-selection-settings`, `tool-subagent` | `delegation` model per child (VISION 3.3 agent presets still ○)                   | VISION                | A feature (per-agent model policy), not a default                                                                                                                                                                                           |
| 8   | Todo list allows several items in progress at once (`allowParallelInProgress`)                            | row `tool-todo`                                           | `todo_write` description already allows parallel items when work runs in parallel | skip                  | Already the behavior                                                                                                                                                                                                                        |

## 2. Approvals, trust and safety

| #   | Preference                                                                                                                                               | Evidence                                                                | notrecode setting / feature                            | Verdict      | Why                                                                                             |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------ | ------------ | ----------------------------------------------------------------------------------------------- |
| 1   | Preset `danger-full-access`: sandbox full access, approvals `never`                                                                                      | row `permission` (`defaultPreset`)                                      | `approvals.mode` (default `ask`)                       | alex profile | Already in the `alex` profile (`"mode": "full-access"`); must never be the default for everyone |
| 2   | Repository trust asked once, then reused                                                                                                                 | DSH permission/trust defaults                                           | `trust.default` (default `ask`), `trust.reaskOnChange` | skip         | Already matches                                                                                 |
| 3   | No feedback, telemetry, session-log or usage uploads (`command-feedback`, `message-feedback`, `session-telemetry-otel`, `session-log-deepseek` disabled) | rows in the NIX-MANAGED region                                          | none: notrecode uploads nothing                        | skip         | Already matches: no telemetry code exists in the repository                                     |
| 4   | Secret values never in config (`secret:brave-api-key`, `secret:DSH_JEV_*`)                                                                               | rows `dshfiles-web-search-brave`, `dshfiles-memory`, `dshfiles-backlog` | `secret:ALIAS` references (PRINCIPLES security 5)      | skip         | Already matches                                                                                 |

## 3. Web shell (themes, layout, density, transcript)

Handed to **h-web-shell** (owner of themes/layout UI) as one message; every row here is a preference, not a change I make.

| #   | Preference                                                                                                                                                                                 | Evidence                                                                                                     | notrecode surface                                                                                                         | Verdict / handoff                                                          |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| 1   | Theme follows the system (Zed: `system`, light `One Light`, dark `One Dark`); DSH theme `light`                                                                                            | `cordis.patch.yml` row `ui-theme`; `assets/zed/settings.jsonc`                                               | `web.theme` default is already `{ mode: 'system' }`; `light`/`dark` switch and per-device persistence belong to the shell | handoff (already the default)                                              |
| 2   | Detailed transcript; tool output collapses when the next input arrives; usage detail shown                                                                                                 | row `dshfiles-chat` (`transcriptView: detailed`, `collapseTiming: next-input`, `performanceUsage: detailed`) | no such settings                                                                                                          | handoff                                                                    |
| 3   | Sidebar: fixed width, expanded header, no brand logo, project colour and machine per row, finished turns grouped, attention colours (approval = warning, input = info, finished = success) | row `thread-sidebar`                                                                                         | thread list in the shell                                                                                                  | handoff                                                                    |
| 4   | Dense graph: comfortable density, flat file view, dates in the graph, only-immutable items hidden off                                                                                      | row `dshfiles-jujutsu` (`graphDensity: comfortable`, `fileView: flat`, `dateHeadings: false`)                | no jj graph view yet                                                                                                      | handoff + VISION (a repository change graph, VISION 5.20)                  |
| 5   | Workbench: right panel native, bottom panel hidden; tabs persist across reloads                                                                                                            | rows `dshfiles-workbench`, `dshfiles-main-tabs` (`persistence: global`)                                      | docklayout: per-device layout, named presets                                                                              | handoff                                                                    |
| 6   | Editor opens file links in the right panel (`editorPlacement: right-panel`, `openFileLinks: true`)                                                                                         | row `dshfiles-editor`                                                                                        | file links in the timeline                                                                                                | handoff                                                                    |
| 7   | Composer hides the approval-mode selector (`hidePermissionSelector: true`)                                                                                                                 | row `dshfiles-rich-composer`                                                                                 | composer                                                                                                                  | alex profile (it only makes sense with a fixed full-access mode) + handoff |
| 8   | Notifications per category: desktop **and** in-app for approval-needed, input-needed, turn-finished, failed; no sound for "stopped"; sounds (soft, chime, bright, low) at volume 1         | row `thread-sidebar` `notificationCategories`                                                                | `notifications.deliver` + the inbox; the desktop plugin is off unless `enabled: true`, and there is no sound              | alex profile (delivery) + VISION (per-category delivery and sound)         |
| 9   | Sidebar keeps every section collapsed by default (archived, pinned, settled, active)                                                                                                       | row `thread-sidebar` `collapsedSections`                                                                     | thread list                                                                                                               | skip                                                                       | One person's tidiness; not obviously better for a new user |
| 10  | Empty-project home shows a text mark and no agent-preset picker                                                                                                                            | row `dshfiles-home`                                                                                          | empty-thread starter tasks (VISION 2.14 ○)                                                                                | skip                                                                       |

## 4. Keyboard and terminal behaviour

Handed to **h-web-shell** (web keybindings) and **h-tui** (terminal behaviour) as one message each.

| #   | Preference                                                                                                                                              | Evidence                                                                              | notrecode surface                                                                                 | Verdict / handoff                                                          |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| 1   | VS Code base keymap; custom chords kept: `cmd-g` Git panel, `cmd-k cmd-m` zoom, `cmd-shift-h` search with replace, `cmd-"` references; `cmd-o` disabled | `assets/zed/keymap.json`, `assets/zed/settings.jsonc` (`base_keymap: VSCode`)         | web: palette `Mod+K` exists; docklayout panels are `Ctrl+Alt` chords only                         | handoff (web)                                                              |
| 2   | `Mod+P` searches threads; `?` opens the shortcut sheet; `G` `I` sequences; single-key shortcuts on (and switchable off for WCAG 2.1.4)                  | row `thread-sidebar` `threadSearchChord: primary+KeyP`; `@dshfiles/shortcuts` README  | no thread-search chord, no shortcut sheet, no sequences                                           | handoff (web) + VISION 10.24 (sheet)                                       |
| 3   | Five-line PageUp/PageDown; `cmd-k` clears the terminal; `Shift+Enter` sends `Esc`+`Return`; `Ctrl+J` stays the shell's line feed in a terminal          | `assets/zed/keymap.json`; `@dshfiles/shortcuts` README                                | TUI paging and keys                                                                               | handoff (TUI)                                                              |
| 4   | Terminal: Flexoki Dark, 160×35, padding 4, no audio bell, no close confirmation, no remembered window size                                              | `modules/terminal.nix`                                                                | TUI: dark theme only (matches), no bell (verified: no `BEL` write in `apps/tui`), no close prompt | handoff (TUI): a light/`--color none` palette and a fixed-size first frame |
| 5   | Mouse on, wheel scrolls, clicks focus (Zed scroll multiplier 3.0)                                                                                       | `tui.mouse` (on by default); `assets/zed/settings.jsonc` `terminal.scroll_multiplier` | `tui.mouse` default on                                                                            | skip: already matches; scroll speed is a handoff detail                    |
| 6   | Escape closes dialogs, `/` autocompletes, `@` mentions files/threads/agents                                                                             | VISION 10.21 ✓, 4.14 ○                                                                | TUI + composer                                                                                    | skip: already the direction, or already a VISION line                      |

## 5. Working style (what the user asks of an agent)

| #   | Preference                                                                                          | Evidence                      | notrecode surface           | Verdict                                            |
| --- | --------------------------------------------------------------------------------------------------- | ----------------------------- | --------------------------- | -------------------------------------------------- |
| 1   | jj, one logical change per revision, Conventional Commit title, body says why, no agent trailers    | `AGENTS.md` §Version control  | `AGENTS.md`, jj integration | skip: already the repository rule                  |
| 2   | Evidence: narrowest check, `Verified:` / `Unverified:`, a regression test that fails before the fix | `AGENTS.md` §Evidence         | `AGENTS.md`, `plans/17`     | skip: already the rule                             |
| 3   | Terse caveman replies with `SHOWCASE` / `FEEDBACK NEEDED`                                           | `AGENTS.md` §Caveman          | agent instructions          | skip: a per-person instruction file, not a setting |
| 4   | `ast-outline` before full reads; grep/glob tools for search                                         | `AGENTS.md` §Code exploration | `AGENTS.md`                 | skip: already the rule                             |
| 5   | No global installs; machine fixes go through Nix                                                    | `AGENTS.md` §Machine setup    | —                           | skip: not a harness setting                        |
| 6   | New feature intent recorded as plain link-free lines in `VISION.md`                                 | `AGENTS.md` §Product and APIs | `VISION.md` + this plan     | skip: already the rule, applied below              |

## 6. Applied: the one default for everyone

```diff
-    pruneMinChars: compactionSettings.pruneMinChars ?? 2_000,
+    pruneMinChars: compactionSettings.pruneMinChars ?? 8_192,
```

`plugins/agent-loop/src/settings.ts`, with `plugins/agent-loop/README.md`, the generated docs page and
`plugins/agent-loop/test/compaction.test.ts`:

1. "keeps a five-kilobyte old tool result: the default pruning floor is 8 KB, so it is summarized, never pruned" — a
   5 000-character tool result older than the kept turns reaches the summarizer intact instead of being replaced by the
   pruned marker.
2. Fails with the old floor (`&& pruneMinChars ?? 2_000` → `1 failed | 2 passed`) and passes with the new one
   (`3 passed`).

## 7. Not applied, and why

1. **No second default.** Everything else the user tuned is either one person's account, route or allowance (models,
   full-access approvals, child-model allowlist), a surface another agent owns (themes, layout, density, keys, terminal),
   or a feature notrecode does not have. Flipping one of those would be a behavior change dressed as a default.
2. **Notifications stay off by default.** The user runs desktop and in-app delivery for four categories; the plugin
   spawns an OS process, so it stays opt-in and the `alex` profile turns it on.
3. **Per-thread JJ workspaces stay opt-in.** The user isolates every thread (`isolateByDefault: true`); automatic
   workspaces cost machine time and disk per thread, so the default stays off and the profile turns it on.
4. **No telemetry to disable.** The user switches every DSH feedback/telemetry/log-upload row off; notrecode has none.

## 8. New features recorded in VISION

1. 3.x — Compaction keeps the names of the skills the agent loaded, so a long thread does not reload them after every
   checkpoint.
2. 10.x — Pruning a large tool result keeps its first and last lines instead of replacing it whole.
3. 6.x — Each notification category chooses its delivery (desktop, in-app, both) and a sound.
4. 5.x — A finished or rebased thread settles on its own after a day and archives after a week.
