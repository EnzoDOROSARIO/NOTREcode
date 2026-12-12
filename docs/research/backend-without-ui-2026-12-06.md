# Backend capabilities without a web surface, 2026-12-06 (owner round 38, items 14 and 15)

Which operations and plugin capabilities a person can reach from the CLI, the TUI or an agent but not from the web UI,
ranked by what it costs a person not to have them; the two built this round; and the operation-namespace audit (item
15). Sources marked _(recall)_ were not reopened today (golden rule 19).

## Method

1. **Registry.** Every entry the CLI can boot (`cliBuiltins`: the runtime's 95 built-ins, the plugin manager, the 16
   capability entries, `config`), resolved without running a setup: 104 entries, 947 operations.
2. **Web references.** An operation counts as reached when a web view names it: its id as a string, or its contract
   constant (`threads.list` → `threadsList`), in `plugins/*/src/ui/**` or `apps/web/src/web/**`. A heuristic: a view
   that calls an operation through a generic path (the palette's generated rows, a Frame panel served by the plugin)
   is not seen, so every row below was checked by hand.
3. **Declared surfaces.** Per plugin, the UI contributions its source declares (`PanelKind`, `SettingsSection`,
   `SlotItem`, `ToolView`, `ComposerCommand`, `MentionSource`, `RowKind`, `PageCommand`) and whether it ships a TUI
   screen (`src/tui`).
4. **Agent-only by design** is left out: seams other operations call (`secrets.backend.*`, `secrets.lookup`,
   `accounts.select/rank/markRefused`, `agent.external.*`, `*.peerSearch`, `*.announce`, `runs.drive/record/body`,
   `drop.peer.deliver`, `drop.outbox.drain`, `relay.serve`), the agent's own tools (`decide.ask`, `advisor.ask`,
   `workflows.run`, `web.fetch`, `web.search`, `browser.*`, `todos.write`, `tools.*`, `events.*`, `page.*`, `tui.*`)
   and writers that record on the way (`improve.record`, `usage.record`, `cache.put`).

Every exposed operation already has a generic web palette row (golden rule 3); "no web surface" here means no view
that shows its data or does its job as a task.

## Ranked gaps

| #   | Plugin (default)                                                      | What a person cannot do in the browser                                                                                                    | TUI has it | Reference to copy                                                        | Verdict                                        |
| --- | --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ------------------------------------------------------------------------ | ---------------------------------------------- |
| 1   | plans (on)                                                            | See a plan's steps, what it waits on, approve or reject its gate, give a parked step more rounds, pause, resume, cancel; start from todos | no         | GitHub Actions run view and deployment review; Inngest run timeline      | **Built**: Plans panel (`uqywyzpx`)            |
| 2   | participants (on)                                                     | Set their own display name, color and picture; nickname an agent or a person whose name collides                                          | People     | Linear Settings › Profile; Telegram / iOS private contact names          | **Built**: Settings › Profile (`uwxrnyrz`)     |
| 3   | members (on)                                                          | Org roles (`orgs.roles.*`), join policy, hiring, the invitation list and Uninvite, member access requests and their decisions             | Members    | Linear Members & roles, GitHub org People, Notion share requests         | Next; belongs with item 3 (multiplayer policy) |
| 4   | relay + pairing (off)                                                 | List and revoke paired devices, answer a pairing request (`pairing.requests/decide`) from the installation side                           | Devices    | Apple ID devices, Tailscale admin Machines, Signal linked devices        | Next: Settings › Devices (security)            |
| 5   | external-hooks (off)                                                  | See imported Claude Code / Codex hooks, approve or revoke each, read the last runs                                                        | no         | VS Code Workspace Trust, GitHub Actions allowed actions                  | Next: Settings section (security)              |
| 6   | handoff (on)                                                          | Hand a thread to another agent, runtime or model, preview the brief, see the hand-off history                                             | Handoff    | Linear assign, Cursor model switch, Zendesk reassign _(recall)_          | Next: a thread header menu row + dialog        |
| 7   | share-links (off)                                                     | List and revoke the public read-only links of a thread                                                                                    | no         | Notion / Google Docs share dialog, Loom link settings                    | Fold into item 1 (Share rebuild)               |
| 8   | runs (on)                                                             | Cancel, pause, fork, replay or prune from the Runs panel; read `runs.timeline`                                                            | Runs       | GitHub Actions re-run / cancel, Temporal Web workflow actions _(recall)_ | Partial: the panel reads, few writes           |
| 9   | triggers (on)                                                         | Create, edit or remove a trigger; run one now; read its sources                                                                           | Triggers   | GitHub Actions schedules, Zapier / Raycast script commands _(recall)_    | Partial: Settings lists, the form is missing   |
| 10  | secret-stores (on)                                                    | See which backends can hold a key and which one writes, with the command that makes one ready                                             | no         | 1Password vault picker, macOS Keychain Access _(recall)_                 | Small: a row in Settings › Secrets             |
| 11  | references (off)                                                      | Save an outside folder or a git URL and attach it to a thread                                                                             | References | Cursor docs/@-folders, Zed project panels _(recall)_                     | Later: a mention source + Settings list        |
| 12  | pr-steward (off)                                                      | Steward a PR: watch, status, stop, merge as a person's decision                                                                           | no         | GitHub PR checks box, Graphite merge queue _(recall)_                    | Later: a row in the Pull request panel         |
| 13  | tailscale (off)                                                       | Start or stop serving over the tailnet, list the tailnet's machines                                                                       | no         | Tailscale admin console                                                  | Later: Settings › Remote access rows           |
| 14  | dsh-compat (off)                                                      | Inspect and import a DSH plugin or profile, map its policies                                                                              | no         | VS Code "Import from Cursor", Raycast import _(recall)_                  | Later: onboarding step for DSH users           |
| 15  | spaces, team, pools, task-collab, chat-bridge, discovery, cache (off) | Their write operations; each has a panel or none                                                                                          | some       | —                                                                        | Off by default; measure use first              |

Ranking: on by default first, then whether a person's decision is blocked (a gate, a revocation, an approval), then
how often the job comes up. Plans ranks first because a plan step can wait for a person with no web control at all;
participants second because every shared thread, presence chip and live cursor shows the name it cannot set.

## Built 1: the Plans panel

| Element                 | Best reference                         | Before                | Verdict                                                                                               |
| ----------------------- | -------------------------------------- | --------------------- | ----------------------------------------------------------------------------------------------------- |
| List of jobs            | Our Goals panel, Linear lists          | none                  | Copy Goals: title, `step X · N steps`, a state chip (Needs approval, Waiting, Running, Done), the age |
| Opening a job           | GitHub Actions jobs → steps            | none                  | Adapt: the row expands in place under a hairline; no second box inside the list's box                 |
| Steps                   | GitHub Actions step list               | CLI table             | Copy: number, status glyph first (✓ ● ◐ ○ ✕), the condition in words, rounds at the end               |
| A gate a person answers | GitHub "Review deployments"            | `notre plans approve` | Copy: what to read, Approve, Reject with a comment                                                    |
| A parked step           | GitHub re-run, `plans.extend`          | CLI only              | Adapt: why it parked, Give more rounds (1–32) with the justification the operation requires           |
| Pause, resume, cancel   | GitHub cancel workflow                 | CLI only              | Copy, with a second ask on Cancel                                                                     |
| Start                   | Linear "convert to project" _(recall)_ | CLI only              | Adapt: pick a thread, preview the steps its todos make (`plans.fromTodos`), then Start plan           |
| Live                    | Inngest run timeline                   | —                     | `plans.watch`; each run event reads the plan again                                                    |

Captures: `apps/web/artifacts/scene-plans-populated-1280-dark.png`, `scene-plans-parked-1280-dark.png`,
`scene-plans-phone-390-dark.png`. Gaps left: no per-step log or diff (GitHub expands a step into its log; a plan's
rounds are agent turns, which the thread already shows), and no filter by thread (Goals has none either).

## Built 2: Settings › Profile

| Element      | Best reference                       | Before   | Verdict                                                                                       |
| ------------ | ------------------------------------ | -------- | --------------------------------------------------------------------------------------------- |
| Picture      | Linear Settings › Profile            | none     | Copy: the picture first, Upload / Change picture and Remove; initials on your color when none |
| Display name | Linear, Slack profile                | none     | Copy: saved on its own, the default as the placeholder, Use default name to go back           |
| Color        | Figma multiplayer colors _(recall)_  | none     | Adapt: the three colors presence and cursors draw, as swatches (a radio group)                |
| Nicknames    | Telegram / iOS private contact names | TUI only | Copy: set in place on the person's row, Enter saves, Escape cancels, Clear removes            |
| Not an admin | —                                    | —        | `participants.list` is `@admin`: the list says so and the profile still edits                 |

Captures: `apps/web/artifacts/scene-participants-populated-1280-dark.png`, `scene-participants-phone-390-dark.png`.
Gap left: the owner editing a token's or a device's profile (`participants.setFor`) stays CLI-only.

## Outside opinions (ask-rephrased)

1. This helper runs at subagent depth 1 of 1 and cannot start agents, so the two-provider round could not run. Round 1
   (neutral need, no default) went to the NOTREcode lead (`session-bec16f09…`, correlation `r38-14-surfaces-round1`) at
   12:20; round 2 with both defaults at 12:55. No answer had arrived when this round closed (13:15): the decisions above
   rest on the references alone, and an answer that arrives later is for the lead to fold in.

## Item 15: operation namespaces

`apps/cli/test/operation-namespaces.test.ts` holds two rules over the same 104 entries: an id starts with its plugin's
id (camel-cased: `agent-presets` → `agentPresets`) or a `<namespace>.*` its manifest declares in
`capabilities.operations`; and a namespace two entries claim (one is named after it, defines into it or declares it)
is listed in `sharedNamespaces` with a reason.

1. **Offenders fixed by declaration (36 ids).** Each was a name its plugin meant and never declared: agent-loop
   (`agent`, `questions`, `turns`, `context`), tools (`fs`, `shell`), workspace (`workspaces`, `vcs`, `thread`),
   code-intel (`code`), ai-accounts (`harness`, `releases`), threads (`messages`, `projects`), mcp (`tools`, `events`),
   server-clients (`server`, `clients`), tracing (`analytics`), triggers (`wake`), web-app (`servers`), host-monitor
   (`peers.host`), plugin-manager (`onboarding`, `presets`).
2. **Shared on purpose (19).** `agent`, `agents`, `code`, `harness`, `host`, `installation`, `notifications`,
   `notify`, `operations`, `presence`, `processes`, `projects`, `runs`, `secrets`, `threads`, `tools`, `ui`, `web`,
   `workspace`; the reason for each is next to it in the test.
3. **Names worth a rename (owner's call; pre-release allows it, but each is a CLI verb and an agent tool name).**
   1. `web.fetch`, `web.search`, `web.providers` (web-tools) sit in the web channel's `web.*` (open, sign in): one word,
      two meanings; `webTools.*` or `internet.*` would split them.
   2. `tools.*` (mcp's tool surface) next to the `tools` entry (the file and shell tools).
   3. `thread.pullRequest.*` (workspace) beside `threads.*`.
   4. `harness.processes` (host-monitor) inside ai-accounts' `harness.*`.
   5. `servers.*` (web-app) beside `server.*` (server-clients).
   6. `agents.send`, `agents.read`, `agents.mail` (agent-mail) inside the agent catalog's `agents.*`.
