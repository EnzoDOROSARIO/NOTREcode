# Plugins page: research and design (owner r18, item 9)

Status: `CANDIDATE` — research done, design proposed, nothing built. The maocode lead validates the decisions in §6
before slice P1 starts.

The owner's ask (r18 item 9): Settings › Plugins is a flat list of 97 rows with a checkbox each; make install and
enable much better, borrowing from VS Code, Raycast, Obsidian and JetBrains, with screenshots per plugin when they
exist and a generated visualization otherwise (mermaid or HTML cards), backend plugins included.

## 1. What maocode has today

| Piece                                                                                           | State                                                                                                                                                                                                           |
| ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [plugin-manager-component.ts](../../apps/web/src/web/views/plugin-manager-component.ts)         | Search, Install, `N of M enabled`, one row per plugin (dot, id, `builtin · version · On · description`, checkbox), an info sheet with the Schema form, install form, packs, versions and revert.               |
| `plugins.list` / `plugins.info` ([contracts.ts](../../plugins/plugin-manager/src/contracts.ts)) | `PluginSummary`: id, name, description, kind, status, version, source, `exposes`, `calls`, permissions, `missing`, placement, onboarding count, diagnostics. `PluginDetail` adds config, Schema, `requires`, lock, steps. |
| Enable / disable                                                                                | `plugins.enable`/`disable` return `ChangeResult` with `files`, `generation` and `followUps` (other plugins' `finalize`). Disable **refuses** while a configured plugin `requires` it (manager.ts:625).           |
| Versions                                                                                        | `plugins.history` + `plugins.revert` ([plugin-host contracts](../../packages/plugin-host/src/contracts.ts)); `plugins.whatsNew` reads `ChangeNote`s.                                                          |
| Per-plugin evidence                                                                             | `features.json` in 60+ plugins (title, summary, surfaces, operations, settings, proof); `artifacts/` in 19 (PNG only in `artifacts`, `portals`, `runs`, `server-clients`; the rest are CLI `.txt`).              |
| UI reach                                                                                        | `ui-metadata.ts` declares slots (29 `slot:` rows); manifests declare `cli` and `tui`; `operations.explain` lists every contribution per operation.                                                              |
| Missing                                                                                         | No area/category, no icon, no screenshot list, no README or changelog in the page, no dependents view, no "what does this plugin touch" view, no URL state for the selected plugin.                            |

## 2. What the references do well

| Reference                                                                                                         | Does well                                                                                                                                                                                                                         | We take                                                                                             |
| ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| **VS Code** extensions view ([docs](https://code.visualstudio.com/docs/configure/extensions/extension-marketplace)) | Sidebar list with sections (Installed, Recommended, Disabled, Outdated) and `@installed @disabled @category:` search filters; detail editor with tabs **Details** (README), **Feature Contributions** (commands, settings, views, languages, generated from `package.json`), **Changelog**, **Dependencies**; disable warns about dependents; "Disable (Workspace)" scope; runtime status (activation time). | Filter tokens in search, generated Contributions tab, Dependencies tab, per-scope enable, changelog tab. |
| **Raycast Store**                                                                                                 | Icon + title + one line; detail = screenshot carousel (shot with its Capture Window command, fixed 2000×1250), list of **commands** each with its own description, README below, author, install count, "Requires" chips.        | Screenshot carousel at a fixed ratio, the plugin's commands as a list, screenshots captured by tooling. |
| **Obsidian** community plugins ([help](https://obsidian.md/help/community-plugins))                               | Installed list in Settings with a toggle, a gear (its settings) and a hotkeys button on each row; browse modal with README rendered; "Check for updates" + update-all; Restricted mode as one global off switch.                  | Row actions (Settings, Keys) next to the switch; update-all; a safe-mode banner when plugins are off.   |
| **JetBrains Marketplace** ([compat](https://plugins.jetbrains.com/docs/intellij/plugin-compatibility.html))       | Installed / Marketplace tabs; detail with **Overview**, **What's New**, **Reviews**, **Additional info**; versions list with compatibility ranges; "Required plugins" and **disable dependents together** dialog; restart-needed banner. | Versions list with what each needs, "turn off together" for dependents, compatibility from `requires.maocode`. |
| **DSH / dshfiles** (`~/dev/dshfiles` settings-shell `dshfiles-plugins-page.tsx`) | Plugins **by category** (10 areas, a test fails when a bundle has none: `bundle-categories.ts`), `N/M` per area, origin segment (dshfiles/Community/All) + status segment (All/Enabled/Disabled), title + package chip + version, row **Settings** button, switch, status dot. `plugin-guide` lists slots with risk (additive / replaces / shell-owned). `capabilities-hub` groups skills, MCP and plugins by trust label. | Area grouping with counts and a missing-area test, two segmented filters, Settings shortcut on the row, slot risk labels, trust labels. |

Rejected: install counts, ratings and reviews (no store, no users yet); Raycast's author avatar (one author today).

## 3. List (Settings › Plugins and the Plugins panel)

1. **Header**: `70 of 97 on`, search, `Install`, `Check for updates` (Obsidian), and an `Update · N` chip when
   `installation.updates` has rows (same data as the status-bar popover, item 2).
2. **Filters** (dshfiles segments, VS Code tokens): origin `Built-in · Installed · All`, status `All · On · Off · Needs
   attention` (failed, missing requirement, pending onboarding). Search accepts `area:agents`, `status:off`, `uses:runs`.
   All of it is URL state (`plugins.q`, `plugins.area`, `plugins.status`) through `url-state.ts`.
3. **Grouped by area** with `on/total` per heading (dshfiles). Areas (one per plugin, declared): Conversation,
   Agents & models, Automation, Projects & code, Collaboration, Hosts & network, Security & secrets, Observability,
   Storage & data, Interface, Core. Core holds what cannot be off (plugin-manager) and is collapsed by default.
4. **Row**: icon (area glyph unless the plugin ships one), name, version, one-line description, status dot with the
   word on hover (`On`, `Off`, `Failed`, `Needs setup`), right side: `Settings` (only when configurable, opens the
   detail on its Settings tab), switch. Kind/source only when not built-in. A failed row shows its first diagnostic
   and the fix command inline. Rows are 44 px on phone, roving arrow keys, `Enter` opens, `Space` toggles.
5. **Toggle** never fails silently: when the plugin has dependents the switch opens the impact dialog (§4.4) instead.

## 4. Detail (a panel kind `plugin`, URL `?plugin=<id>&plugin.tab=<tab>`)

Opens as a dock panel on desktop (two instances independent, rule 7) and a full-screen sheet on phone. Header:
icon, name, version, area, source, status; actions `Turn on/off`, `Update` (installed with an incoming version),
`Revert…` (versions tab), `Remove` (installed only, explicit confirm), overflow `Copy id`, `Export config`.

Tabs (VS Code + JetBrains), each hidden when empty:

1. **Overview** — screenshot carousel when the plugin has screenshots (Raycast: fixed 16:10 frame, desktop/phone
   toggle, keyboard arrows, captions), else the generated **Anatomy** card (§4.1). Below: the features from
   `features.json` as a list (title + summary + surfaces chips + a "proved by" count), then the README.
2. **Settings** — today's Schema form, with per-scope (installation / project) like VS Code's workspace disable,
   and the modified-from-default marker the settings page already uses.
3. **Contributions** — generated, never hand-written (VS Code Feature Contributions): operations it serves (exposed
   ones marked with their channels), contributions on other plugins' operations by phase (`admit`, `prepare`,
   `around`, `impl`, `finalize`, `observe`), UI slots it fills with risk label (dshfiles plugin-guide: additive /
   replaces / shell-owned), CLI commands, TUI screens, palette actions, settings keys.
4. **Dependencies** — requires (plugins with range and found version, operations, resources) and **dependents**
   split three ways: _turned off with it_ (`requires.plugins`, transitive), _loses a feature_ (calls its operations
   through `calls`/`access.operations` but does not require it), _fills its slots_ (UI parts living in its slots).
5. **Permissions** — `permissions`, `access` reads/writes, operations it may call, placement, isolation; trust
   wording from capabilities-hub ("Executable code", "Agent instructions").
6. **Versions** — `plugins.history` rows (active / good / rejected / reverted, with reason) with `Revert` per row,
   and the `ChangeNote`s as the changelog, newest first, unread ones marked (`plugins.whatsNewAck` on view).

### 4.1 Anatomy: the generated visualization

For every plugin, built from the same data as the Contributions and Dependencies tabs (one query, §5):

1. Default render is an **HTML card** in the existing design tokens: three columns `needs → plugin → reaches`
   (left: required plugins and called operations; centre: the plugin with its operations; right: slots, CLI, TUI,
   other plugins' operations it decorates, grouped by phase). Cheap, accessible, stacks to one column at 390 px.
2. `Diagram` toggle renders the same graph as **mermaid** `flowchart LR` through the existing lazy
   `MermaidDiagram` mount (`views/markdown-view.ts`), for the dependency web across plugins (depth 2).
3. Over 40 nodes the card collapses each group to a count with an expander; mermaid is offered only under 60 nodes.

### 4.2 Screenshots

A plugin's screenshots are the PNGs in its `artifacts/` (or `ui/`) named `<name>-desktop-*.png` /
`<name>-phone-*.png`, the files `MAOCODE_SCREENSHOTS=1` already writes; the manifest's `screenshots` list (§5) orders
them and gives captions. They reach the page through a read-only `plugins.asset` query (plugin id + file name from
that list only, bounded size, content-addressed cache header), never a path from the client.

### 4.3 Install

The install form becomes a sheet with source tabs (Folder · Git · npm · Claude Code plugin) and a **preview step**
before anything is written (JetBrains' "Required plugins" + packs' existing `packsPreview`): name, version,
permissions asked, requirements met/missing, what it will add (from its manifest: operations, slots, commands).

### 4.4 Turning off: impact and follow-ups (golden rule 1, any plugin off)

1. The detail and the toggle read `plugins.impact` (§5) before acting: _turned off with it_, _loses a feature_,
   _UI that disappears_ (slots and panels), _onboarding left undone_.
2. With no dependents the switch acts at once. With dependents a dialog lists them and offers
   `Turn off <id> and N plugins` (JetBrains) or `Cancel`; the cascade is an explicit `withDependents: true` field on
   `plugins.disable` with no default (destructive-op rule), and the `ChangeResult` names every plugin it turned off.
3. After the change the page shows the result's `files`, `generation` and **followUps** as a dismissable notice
   under the header (one row per follow-up: message + `next` command as a button or a copyable line), e.g. the
   processes that keep running after `processes` goes off. `Undo` re-enables the same set.
4. Core plugins (plugin-manager) show a disabled switch with the reason on hover, never a refusal after the click.

## 5. What each plugin must declare

Manifest additions (`PluginManifest` in [manifest.ts](../../packages/runtime/src/manifest.ts)), all optional for
third-party plugins, required for built-ins by a test (dshfiles' missing-category test):

| Field         | Shape                                                                       | Default when absent                                   |
| ------------- | --------------------------------------------------------------------------- | ----------------------------------------------------- |
| `area`        | one of the §3.3 literals                                                    | `other` (built-ins: test fails)                       |
| `icon`        | a design-system icon name, or `./icon.svg` (≤ 8 kB, sanitized)              | the area glyph                                        |
| `screenshots` | `[{ file, caption, surface: 'desktop' \| 'phone' }]`, files under the package | discovered `*-desktop-*`/`*-phone-*` PNGs in `artifacts/` |
| `readme`      | `./README.md`                                                               | the package's `README.md` when present                |
| `core`        | `true` when the plugin cannot be turned off                                 | `false`                                               |

Already declared and reused as is: `name`, `description`, `version`, `requires`, `capabilities`, `onboarding`, `cli`,
`tui`, `features.json` (Overview features + proof), `ChangeNote`s (changelog), `ui-metadata.ts` slots.

New read-only operations (exposed on every channel, so `mao plugins impact budgets` and an agent see the same):

1. `plugins.anatomy { id }` → operations served, contributions by phase (from `operations.explain`), slots with
   risk, CLI commands, TUI screens, settings keys, requires, dependents in the three kinds.
2. `plugins.impact { id, enabled: false }` → `{ turnsOff, degrades, uiRemoved, followUps }`; the dialog and the CLI's
   `mao plugins disable` refusal both read it.
3. `plugins.asset { id, file }` → bytes of one declared screenshot or icon.

`PluginSummary` gains `area`, `icon`, `screenshots` (count), `core`; `plugins.disable` gains `withDependents`.

## 6. Decisions for the maocode lead

| #   | Decision                                                                                     | Proposed   |
| --- | -------------------------------------------------------------------------------------------- | ---------- |
| D1  | Group the list by a declared `area` (11 areas), with a test that fails when a built-in lacks one | PREFERRED |
| D2  | Detail is a dock panel kind `plugin` with tabs Overview/Settings/Contributions/Dependencies/Permissions/Versions | PREFERRED |
| D3  | Screenshots come from each plugin's `artifacts/` PNGs, ordered by an optional manifest list, served by `plugins.asset` | PREFERRED |
| D4  | No screenshots → generated Anatomy, HTML card by default, mermaid on toggle                  | PREFERRED  |
| D5  | Disable with dependents becomes a dialog + explicit `withDependents` cascade instead of a refusal | PREFERRED |
| D6  | `plugins.anatomy` and `plugins.impact` as new exposed queries (CLI, MCP, agent, web)         | PREFERRED  |
| D7  | Search filter tokens (`area:`, `status:`, `uses:`) besides the two segmented filters          | CANDIDATE  |
| D8  | Install preview step before writing                                                          | CANDIDATE  |

## 7. Slices (each one jj revision, failing-first test, desktop 1280 + phone 390 screenshots)

| #   | Slice                                                                       | Failing-first test                                                                  |
| --- | --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| P1  | `area`, `icon`, `screenshots`, `core` in the manifest + every built-in tagged | `packages/runtime/test/manifest.test.ts`: a built-in with no area fails             |
| P2  | `plugins.anatomy` + `plugins.impact` (+ CLI `mao plugins impact`)            | plugin-manager test: `budgets` anatomy lists its slot and ops; `threads` impact lists `inbox` in `turnsOff` |
| P3  | List grouped by area, segments, URL state, row Settings button              | `apps/web/test` island test: groups and counts from a fixture list; URL round-trip  |
| P4  | `plugin` panel kind with tabs; two instances independent                     | panel test opening two plugins, switching one tab                                   |
| P5  | Anatomy HTML card + mermaid toggle                                          | island test: anatomy of a fixture renders three columns; >40 nodes collapses        |
| P6  | `plugins.asset` + screenshot carousel                                       | op test refuses an undeclared file; island test shows the carousel when declared    |
| P7  | Disable impact dialog + `withDependents` + followUps notice + Undo          | manager test: cascade off turns off dependents; page test shows followUps          |
| P8  | Versions tab: history + changelog + revert per row                          | island test: rows from `plugins.history`, unread notes marked                       |
| P9  | Install sheet with preview step                                             | page test: preview lists permissions before `plugins.install` is called              |

Resume here: waiting on the lead's answer to §6.
