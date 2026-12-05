# Research

Long-form research notes: what other software does, with sources, and what it means for maocode. A note is evidence,
not a decision: decisions go to a status-tagged row in `plans/*.md`, adopt / adapt / reject verdicts to
[plans/15-inspiration.md](../../plans/15-inspiration.md), and reusable rules to `.agents/skills/`. Name a note
`<topic>-<yyyy-mm-dd>.md`; sources are cited as links, fetched pages are quoted as data.

| Note                                                                             | Question it answers                                                                                                                                                |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [secret-sharing-2026-12-05.md](secret-sharing-2026-12-05.md)                     | Which secrets UI (GitHub org secrets, Vercel env, Infisical, 1Password) the Secrets page and grants copy, element by element                                       |
| [ux-patterns-2026-12-05.md](ux-patterns-2026-12-05.md)                           | Which concrete UX patterns make 14 non-harness apps (Linear, Figma, Raycast, Superhuman…) feel good                                                                |
| [inspiring-ui-2026-12-05.md](inspiring-ui-2026-12-05.md)                         | Which UI ideas from those apps translate to maocode or open a new use case, with value and cost                                                                    |
| [chat-patterns-2026-12-05.md](chat-patterns-2026-12-05.md)                       | Which messaging and chat UX (Slack, Zulip, Telegram, Linear, Discord…) translates to threads                                                                       |
| [beyond-watchtower-2026-12-05.md](beyond-watchtower-2026-12-05.md)               | Which software outside the watchtower list and the usual UX darlings has ideas worth taking                                                                        |
| [watchtower-2026-12-05.md](watchtower-2026-12-05.md)                             | What t3code, OpenCode, Claude Code, Codex, pi and DSH shipped since 2026-11-28 that maocode lacks, ranked, with plan-row coverage                                  |
| [linear-board.md](linear-board.md)                                               | Which of Linear's board and list views, display options, keyboard, selection, peek, sub-issues and triage the backlog board takes                                  |
| [backlog-open-and-compose-2026-12-05.md](backlog-open-and-compose-2026-12-05.md) | How Linear opens an issue (page, peek) without moving the board, and which composer the backlog writes with (DSH's)                                                |
| [synthesis-2026-12-05.md](synthesis-2026-12-05.md)                               | What no harness has yet, what they all miss, which unwritten rules maocode already follows, and which PoCs to build                                                |
| [psychoscript-2026-12-05.md](psychoscript-2026-12-05.md)                         | Whether psychoscript (a confined JS interpreter) should back code mode, with startup and 10-call numbers on this Mac                                               |
| [conformance-2026-12-05.md](conformance-2026-12-05.md)                           | Which VISION ✓/◐ lines, PRINCIPLES rules, golden rules and `DECIDED` plan rows the code actually holds, and which side should change                               |
| [dogfood-2026-12-05-d-phone.md](dogfood-2026-12-05-d-phone.md)                   | What breaks on the live install at 390 px with touch: long press, sheets, focus, palette, composer, settings, rail                                                 |
| [dogfood-2026-12-05-evening.md](dogfood-2026-12-05-evening.md)                   | What today's web surfaces (Usage, Fleet, Harnesses, Policies, palette, backlog, Host…) do wrong on a scratch instance at 1280 and 390                              |
| [fleet-and-clients-2026-12-05.md](fleet-and-clients-2026-12-05.md)               | How dshfiles, Tailscale, Buildkite and Fly show a fleet of machines, and how presence lists name where a client is                                                 |
| [web-chrome-r28-2026-12-05.md](web-chrome-r28-2026-12-05.md)                     | URL leftovers, filter bar, rail glyphs, panel names, palette matching and why operation forms moved under `>`                                                      |
| [panel-audit-2026-12-05.md](panel-audit-2026-12-05.md)                           | Which panel kinds hit the replicate-best red flags, ranked, and what Problems, Running elsewhere, Operations and Plugin copied                                     |
| [marketplace-2026-12-05.md](marketplace-2026-12-05.md)                           | How VS Code, Raycast, Obsidian and JetBrains present plugins, how Linear onboards, and every way a plugin can be published                                         |
| [host-performance-2026-12-05.md](host-performance-2026-12-05.md)                 | How btop, htop, Activity Monitor, Stats and Grafana show a machine, and what a host dashboard that attributes load to maocode takes                                |
| [usage-panel-2026-12-05.md](usage-panel-2026-12-05.md)                           | The Usage panel against dshfiles, OpenAI, Anthropic, Vercel and Cursor: anatomy, what to copy, what to skip                                                        |
| [panel-header-actions-2026-12-05.md](panel-header-actions-2026-12-05.md)         | A view's own actions in the frame round it, against VS Code, JetBrains, Linear and Figma: placement, overflow, phone                                               |
| [clients-landing-queue-2026-12-05.md](clients-landing-queue-2026-12-05.md)       | Clients as devices (GitHub Sessions, Google devices, Tailscale) and the Landing queue as sections (GitHub merge queue, Mergify, Graphite)                          |
| [operations-graph-2026-12-05.md](operations-graph-2026-12-05.md)                 | How an operation's plan reads as a node view (GitHub Actions graph, DevTools Styles), from two fresh agents in two rounds                                          |
| [rail-r31-2026-12-05.md](rail-r31-2026-12-05.md)                                 | The rail's density, folder badges, in-folder reorder, folder icons and top/foot sections (VS Code activity bar, macOS Dock, iOS folders, Arc)                      |
| [policies-workspaces-2026-12-05.md](policies-workspaces-2026-12-05.md)           | How Cloudflare, Tailscale and GitHub lay out rules and test them, how VS Code and lazyjj list a workspace's changes, and how phone tab switchers open a tab's menu |
| [chrome-r29-2026-12-05.md](chrome-r29-2026-12-05.md)                             | Palette width, tooltip timing, inline rename, the view picker, Host by thread, Add a machine: references, verdicts, the lead's answer                              |
| [panels-r29b-2026-12-05.md](panels-r29b-2026-12-05.md)                           | What Watchtower, Runs, Processes and Subscriptions copied from Feedly, GitHub Actions, VS Code terminals and Linear subscribers, and the gaps left                 |
| [panels-n8-2026-12-06.md](panels-n8-2026-12-06.md)                               | What Portals, Thread browser and Update maocode copied from VS Code Ports, ngrok, Browserbase, Playwright and VS Code/Raycast updates                              |
| [host-picker-2026-12-06.md](host-picker-2026-12-06.md)                           | How Grafana, Netdata and Tailscale pick, mark unreachable, rename and remove machines, for the Host panel picker and fleet Forget                                  |

The distilled checklist agents apply while building UI is the `ux-patterns` skill
([.agents/skills/ux-patterns/SKILL.md](../../.agents/skills/ux-patterns/SKILL.md)); the multiplayer research feeds
[plans/work/multiplayer.md](../../plans/work/multiplayer.md).
