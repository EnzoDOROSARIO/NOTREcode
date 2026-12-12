# Policies, Workspaces and the phone tab menu, 2026-12-05

Owner-approved rebuilds of the panel audit's rows 6 and 7 (`panel-audit-2026-12-05.md`, in the lead's line) and the phone
tab switcher's long-press menu, after the `replicate-best` skill. Sources marked _(recall)_ were not reopened today
(golden rule 19).

## Policies — Cloudflare's custom rules, Tailscale's policy preview, GitHub's rulesets

Before: the rules as `tool · /match/ · saved · on`, and a tester asking for an operation id and the call's input as JSON
in two text fields (RF2).

1. Cloudflare WAF custom rules ([docs](https://developers.cloudflare.com/waf/custom-rules/create-dashboard/)): a rule
   reads "When incoming requests match" a Field / Operator / Value condition, "Then take action" Block; the list shows
   each rule's name, its condition, its action and an on/off switch. Fields and actions are picked from dropdowns, never
   typed as expressions unless the person asks for the expression editor.
2. Tailscale's policy editor _(recall)_: a "Preview rules" tab picks a user or a device from a list and shows which
   rules apply to it, the matching lines marked; tests in the policy file name a source and a destination.
3. GitHub rulesets _(recall)_: one row per ruleset with its enforcement status (Active, Disabled) and its target; the
   bypass list and targets are chosen from pickers.

| Element            | Best at                | notrecode before               | Verdict                                                                                      |
| ------------------ | ---------------------- | ------------------------------ | -------------------------------------------------------------------------------------------- |
| Rule line          | Cloudflare             | `demo.* · /push/ · saved · on` | Copy: "When `demo.*` runs · input matches `/push/`", then a Deny / Off chip and its source   |
| Enforcement status | GitHub                 | `on` / `off` in the facts      | Copy as the chip (Deny when on, Off when off)                                                |
| Test a call        | Tailscale preview      | id and JSON text fields        | Copy: pick the operation (VS Code quick-open: search, grouped by namespace, id beside title) |
| Call input         | Cloudflare's dropdowns | JSON text                      | Adapt: the palette's own Schema form (`@notrecode/web-plugin/operation-form`), thread picker   |
| Matching rule      | Tailscale              | named in a sentence            | Copy: the deciding rule's row is marked                                                      |
| Create a rule      | Cloudflare, GitHub     | `notre policies save` only     | Skip: a policy binds the agent only while a person holds it (`policies.save` refuses agents) |

The picker reads `operations.list` (every operation, agent tools such as `shell.run` included, not only exposed ones);
an operation with no exposure gets its form from `operations.contracts`.

## Workspaces — VS Code's Source Control, lazyjj, Tower

Before: each row titled `thread-<uuid>`, the absolute path and a raw `jj status` dump under Details (RF1).

1. VS Code Source Control with several repositories _(recall;
   https://code.visualstudio.com/docs/sourcecontrol/overview)_: one section per repository (name, branch, sync
   counts), its Changes list one 22 px row per file — file name, folder muted, a coloured status letter (M, A, D, R) at
   the end — and the commit action on the section.
2. lazyjj / jj-fzf _(recall)_: the log as short change id (coloured, mono) and the description's first line; conflicts
   marked.
3. Tower / GitKraken _(recall)_: a branch's commits ahead of its base as a list, the file changes per selection.

| Element       | Best at | notrecode before     | Verdict                                                                  |
| ------------- | ------- | -------------------- | ------------------------------------------------------------------------ |
| Row title     | VS Code | `thread-<uuid>`      | Adapt: the thread's title (`threads.get`), the workspace name as tooltip |
| Base and work | VS Code | `jj · base main · …` | Keep, with the project's name first                                      |
| Changes       | VS Code | raw `jj status`      | Copy: name, folder muted, status letter; first 6, "N more"               |
| Revisions     | lazyjj  | none in the row      | Copy: 8-char change id, first line, conflict chip                        |
| Path          | Tower   | always shown         | Adapt: `⋯` › Copy path                                                   |

`workspaces.status` now answers `files` (jj `diff --summary` from the base, git `diff --name-status` plus untracked
files), parsed by one `FileChanges` module that `vcs.show` shares.

## Phone tab menu — iOS Safari's and Chrome Android's tab switchers

Safari on iOS and Chrome on Android open a tab's menu on a long press of the tab _(recall)_: Close, Close other tabs,
Pin, Rename where the browser has tab groups. notrecode's phone switcher had no menu at all. Taken: the held touch (the
page's own row long-press gesture: 500 ms within 10 px, the release's click swallowed), Android's context menu and
Shift+F10 open the shell's desktop tab menu, hung from the switcher item; Edit title draws its field in place of the
item, as on a desktop tab.

## Gaps left

1. The Workspaces kind is listed by `ui.contributions` but neither the palette nor the rail's launcher offers it in a
   scratch dev session (pre-existing; no browser screenshot of the rebuilt panel for that reason — scene tests only).
2. No "create a rule" in the Policies panel, on purpose (above).
3. A non-thread tab has no Rename on main; the lead's "name a panel kind your own way" adds it to the same menu.
