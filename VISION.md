# Vision

maocode is a coding and multi-agent harness. Every behavior in it is a typed operation that extensions can replace,
guard, decorate or observe. The same product runs two ways without changing how it works: a small local command-line
tool that starts in under 200 ms with no services, or a network of independently run installations where people and
agents work together, automate work, and share machines and model capacity.

This file lists what the user wants maocode to do: one line per feature, in user terms. It describes the product
closely enough to rebuild it on another stack. It names no files, packages or code. The reasons, evidence and status
detail for each line live in the plans, keyed by section and number. Numbers are stable, and new lines go at the end
of their section.

Status: ✓ done · ◐ partly built · ○ not built · ✗ rejected or deferred (the line says which).

## 1. Core platform and plugins

1. ✓ Every behavior is a typed operation (reads, writes, UI actions, agent actions, routing, installs). Plugins can guard, prepare, wrap, replace, finalize or observe it without changing its callers.
2. ✓ Plugins declare their order. Two plugins that replace the same behavior is an error naming both, never a load-order accident.
3. ✓ Behavior can differ per installation, organization, user, project and thread, with a predictable precedence.
4. ✓ An operation nobody extends costs about one lookup per call.
5. ✓ The core knows nothing about agents, threads or models. The agent loop, storage, UI, CLI and transports are plugins written on the same API third parties use.
6. ✓ Plugins are written in typed functional TypeScript, with the effect system exposed directly.
7. ✓ Server plugins hot-reload without downtime. Work already running keeps the behavior it started with.
8. ✓ Every plugin version is kept. A version that misbehaves after an update is reverted automatically, and any earlier version can be restored, also after a restart.
9. ◐ Web UI plugin code hot-reloads and keeps UI state and connections. An edit is not re-tested yet.
10. ✓ Add, install, configure, enable, disable, update and remove a plugin from the CLI, the web UI, an agent, MCP or by editing files. Each path shows what changed.
11. ✓ Plugins install from a directory, a git URL or npm, recorded in a lockfile with the permissions they were granted.
12. ✓ Packs: one installable bundle of plugins, settings, agents, skills, automations, MCP servers and prompts. A pack is previewed, updated and removed item by item.
13. ✓ Claude Code plugins install as packs.
14. ✓ Agents scaffold, test and activate new plugins themselves.
15. ✓ A plugin declares what it depends on (with version ranges), the maocode plugin API it needs, the resources it needs (programs, environment variables, memory), where it runs and the permissions it asks for, all checked before it is installed, enabled or updated. Only the local loader exists, so a worker or remote placement is recorded and flagged.
16. ◐ Retired plugin versions are unloaded from memory. Isolated, other-language and WASM plugins are; trusted in-process ones are not.
17. ◐ Plugins run in-process, in an isolated child process, as a process in any language, as WASM or as a Lua script. Plugins on a remote machine are not built.
18. ✓ WASM plugins let any language with a WASM toolchain extend maocode, with permission-checked calls back into the harness.
19. ✓ Lua scripts handle small hooks, conditions and policies without a TypeScript project.
20. ◐ Components in other languages work over language-neutral contracts. Plugins in Python, Go or any language over stdio are done, and every operation's contract and compatibility fingerprint can be read on every channel. Callers in other languages over HTTP are proven only in a prototype.
21. ○ A Promise-based plugin API as a secondary convenience (optional, undecided).
22. ◐ Plugins written for DSH work. Unmodified ones load through a compatibility layer, the important ones are ported natively, and a migration guide covers the rest. DSH UI plugins do not render yet.
23. ○ OpenCode plugins work.
24. ✗ A core in Gleam/BEAM, Go or Rust (rejected: native code only for measured bottlenecks).
25. ✓ Named profiles. The default experience is minimal, and the user can switch to a custom profile ("main", "web" or one under their own name) or build one. Collaborators on a repository each keep their own profile: a same-named home profile layers over the committed one instead of hiding it.
26. ◐ Presets over packs: three named recipes (essentials, daily, team). Before applying, a preset shows one sentence and every plugin it names with the exact change for each, unchanged ones included, and applying refuses with nothing written, naming the fresh plan, when the state moved since that preview. A preset never carries a removal, and undoing a pack puts back what it wrote instead of overwriting edits made since. missing: recipes beyond the three built in, and `everything` is deliberately not offered, because one preset switching every plugin would also switch those a person left off.
27. ◐ Safe mode starts the product with only the core plugins, from one switch, when something is broken. `mao --safe` and `MAOCODE_SAFE=1` boot with no profile, project config or plugin file and print how to leave; the web host does not read the switch yet.
28. ◐ A shared profile carries plugins and general settings, never a person's accounts, models, secret names or machine paths. Accounts are enforced: the runtime refuses a profile committed in a project that carries `accounts`, and the same-named home profile holds them.
29. ✓ A plugin file dropped in the installation's own plugin folder runs against the public API the guide promises, with nothing installed beside it: the process that loads plugins registers those modules and writes a shim next to the plugin file that re-exports the running copies, so a plugin and the harness share one effect system and one schema identity; an isolated child gets the same modules and registers them itself, a package the user installed there is never overwritten, the generated shims stay out of version control and out of the trust fingerprint, and a boot with no plugin files imports none of it. Proven on the shipped bundle and on the compiled binary.

## 2. Operations and configuration

1. ✓ Every setting has a schema, a default, a description and scopes. The user sees where each value comes from and what differs from the defaults.
2. ✓ Settings change live, without a restart. Settings that need a restart say so.
3. ✓ Export, share and import the whole configuration, or just one plugin's or one feature's, never carrying a secret.
4. ✓ "Explain" shows why an operation runs the way it does: which implementation won, which ones it shadowed, and every step.
5. ✓ Operations can be configured as data, with history, diff and rollback. Agents propose changes and a person approves them, and the plugin's user guide explains how.
6. ✓ Claude Code and Codex hooks run inside maocode, each one approved, and the plugin's user guide explains how.
7. ✓ A guided first run: trust the project, detect existing CLI logins, pick a cheap default model, set approvals, start a first thread. It is resumable, skippable, and can run unattended.
8. ✓ Plugins that need setup bring their own onboarding steps.
9. ✓ An operations browser that shows the live registry and how each call would run, in the command line, for agents and as an Operations panel in the web app.
10. ◐ Settings carry deprecation and removal dates: the configuration diff marks a stale option, says when it goes and what replaces it, and the settings view does not mark it yet.
11. ◐ The user can set maocode up from outside it: the docs site's plugin catalog shows every built-in, what it does, on or off by default, real use cases, its screenshots and recorded CLI sessions, and a profile builder turns a choice into a `mao config import` string, a profile file or, through `mao setup --web`, an applied configuration (`pnpm run docs:serve`). `mao setup --web` now serves a local Vite setup app (`apps/setup`) that runs the whole flow on loopback: filter the built-ins, open one, paste a key into the local secret store, see the exact `mao config set` lines, review, apply, finish. missing: no local detection or account adoption in that app, no task presets, the docs catalog does not link to it yet, no short videos, the site is not deployed and the in-app gallery is not built.
12. ◐ Every plugin describes its features in user terms: what it does for you, where it lives, how to try it, and a screenshot. 80 of the 82 plugin folders ship a feature list (every plugin but the events bus and the SQLite storage), `features:check` counts each plugin's features, its missing proofs and its broken proofs against a ceiling of 0 that only goes down, and the docs pages generated from them passed that check with no missing or broken proof; each built-in still has its per-plugin catalog entry (pitch, use cases, key settings, screenshots). missing: the feature list is per plugin and not per feature, two folders have none, and onboarding and an in-app gallery do not read it yet.
13. ✓ A calm first run. The first screen fits the window and the composer is always visible. Finished setup steps stay visible but folded. There is never more than one prompt at a time.
14. ✓ An empty thread offers three starter tasks for the current project. Picking one puts it in the composer without sending it.
15. ✓ Every empty view offers one next action.
16. ○ "What's new" lists plugin changes since the user's last visit, in user terms.
17. ✓ Settings open in a dialog that can expand to the whole window or open as a tab, then be docked, split or moved like any other panel, and the sections are a vertical, grouped list (General, Agents & models, Plugins, Data, Advanced) with one panel at a time, a filter once there are more than eight, and a phone Back control, so no section hides behind a tab strip at 1280 px or 390 px.
18. ✓ Each setting has a control for its type (switch, choice, number with its bounds, text, secret reference, list, key–value list, a group of fields, a list of groups, a choice between kinds, an on/off switch for a value that may be off), the value is checked before it is sent, and Settings and the plugin manager share the same controls. A setting marked deprecated says so with its removal date.
19. ✓ Setup asks for a usable model before anything else and never ends "complete" while no model can answer; a step whose action did not take effect prints the value its check saw instead of the static hint.
20. ✓ `mao doctor` names a configuration the next boot would reject, and the agent a turn would actually pick, so a home that cannot run never reads all-green.
21. ✓ A five-minute quick start and a concepts page in the docs, checked as a scripted run so the commands and the output a new user sees stay true.
22. ✓ A fresh installation with no configured model answers its first turn with the offline demo and says how to connect a real model. missing: none for the offline first turn.
23. ◐ Config composition beyond a single `extends`: a profile names several profiles to start from (`use`: `["full", "web"]`), or that many plus only the parts of one (`"strict[plugins]"`), applied in order with the whole stack `defaults → installation → profile → project → thread` unchanged, each composed document named in `profiles.get` (`contributions`, with the parts it gave) and `profiles.list` (`composition`), and a loop, a missing document, an unreadable format version, an unknown part or both `extends` and `use` refused by its own named error with the file and the next step; `extends` stays valid unchanged. missing: composing across installations (a `use` entry only names a profile this home, project or build offers), and no docs page beyond the plugin README yet.

## 3. Agent harness

1. ✓ Native agent loop: streaming turns, tool calls, interrupt, and steering that lands mid-turn ("steer now" or "at the next step").
2. ◐ The same thread can run on Claude Code or Codex through their official CLIs, with the same workspace and run control. Codex app-server and pi are not built yet.
3. ✓ Named agents with role prompts and presets as data (instructions, model, tool set, approvals, step budget), chosen per thread, resolved home first and never able to widen what the thread may do; two presets ship built in.
4. ✓ Subagents: a coordinator delegates tasks to child threads, ends its turn, and wakes up with their results.
5. ✓ Long-running goals: the agent keeps working across rounds until the goal is done with evidence, blocked, stalled or out of budget.
6. ✓ Plan mode: explore read-only, then approve the plan to build it.
7. ✓ Context compaction, a stable prompt prefix that benefits from provider prompt caching (a subagent's lineage rides after it as a `<thread-lineage>` turn, so a spawn sends its coordinator's tools and system prompt byte for byte and pays no prefix tokens of its own), and a context inspector. The system message is built in one documented order (agent prompt, instructions, memory digest, mode), the memory digest is frozen per thread and generation so only a compaction moves the cached bytes, the cache key is the thread id, and Anthropic spends a four-breakpoint budget in tools then system then messages order (a fifth breakpoint is an API error) while OpenAI routes the same key per conversation. A thread now reports what each turn read, paid for and wrote for the next call, cache writes included, per group, and a runtime reminder reaches the model as its own typed part, appended and stored as the delta since the previous call so the cached prefix is never rewritten, kept apart from what a person typed and reused after a restart. missing: two consecutive turns proven byte-identical, the reason a miss happened, and a prune boundary that can never edit inside the live window; the excluded middle on the cheap-model re-measurement stays in §16.
8. ✓ Instructions come from nested AGENTS.md and CLAUDE.md files, path-scoped rules and imports, each shown with the reason it loaded.
9. ✓ The edit format is chosen per model.
10. ✓ Code mode: the model writes one short TypeScript program against the operations it may call, and the program runs in a sandbox.
11. ✓ Approval modes (ask, auto-edit, full access) per thread or project. A refused action parks the run until a person decides.
12. ✓ A tool the model uses to ask the user a question, with choices and an optional rendered preview. A subagent's question reaches the person in the top thread of its delegation chain, with its inbox row pointing there.
13. ✓ Review gates: finished work waits in review with its diff, line comments go back to the agent, reviewer agents must quote code exactly, and each run has one approval envelope.
14. ◐ Several reviewer agents work in parallel, and a second agent confirms each finding.
15. ✓ Per-turn checkpoints: rewind the conversation and the files together.
16. ✓ Hand a thread to a fresh context or another runtime with a brief, and its user guide explains how.
17. ○ Best-of-N: several attempts run in parallel workspaces, then are compared and merged.
18. ○ Agents check UI work in a worker-local, isolated browser shown next to the thread, alongside the dev servers the thread started. missing: switchable browser plugin, lifecycle and approval proof, secure worker access, and live panel.
19. ◐ An opt-in advisor consults a configured second model on a bounded thread excerpt through `advisor.ask`. missing: automatic difficult-step routing and approval risk review.
20. ✓ Search every agent session on the machine (Claude Code, Codex, opencode, pi) together with maocode threads.
21. ✓ Goals stop on their own when rounds make no progress, and continue only with a stated reason.
22. ◐ Project checks are trusted project commands whose passing results are recorded as receipts. "Done" means the checks passed, and finished work can land on its own once they pass. Checks, receipts and the done rule work; landing on its own once they pass is not built.
23. ✓ Test results show as a card: results per file, failures with diffs and code, and an "ask to fix" action.
24. ✓ A side chat about the current thread, opened in a side panel without disturbing the thread: `threads.side.open` makes (or reuses) one child thread per parent and records the link, `threads.side.ask` sends a question with a bounded read-only copy of the parent's transcript into that side thread only, and `threads.side.promote` copies one chosen answer into the parent as a visible note; the web palette opens it in the right dock beside the thread (a sheet on a 390 px phone), the TUI has the same rows at `/side`, and `mao threads side open|ask|promote` do it from the CLI. missing: promoting more than one answer at once, and a side chat of a side chat.
25. ✓ Compaction keeps the names of the skills the agent loaded, so a long thread does not reload them after every checkpoint.
26. ✓ Pruning a large old tool result keeps its first and last lines instead of replacing the whole result.
27. ✓ OpenCode, Copilot and Mistral Vibe run as agents through their official CLIs next to Claude Code and Codex, with a CLI's own auto-approve flag passed only when the thread runs in full access and every refused tool naming the switch that would allow it.
28. ✓ A batched tool-call step. Read-only calls in one model step overlap up to a configurable cap (agent loop concurrency, 8 by default, 1 to keep every call serial), a write stays a barrier, results keep the model's order, each activity start and commit is gated by the model index so replay reuses the existing keys, and every `now` steering cut reaches every call it should. missing: a mutation cannot opt into overlapping (only reads do), and the wall-clock win of a ten-read step is recorded in no benchmark yet.
29. ✓ The agent loop runs where there is no filesystem: the turn core takes no FileSystem or Path dependency, so a hosted composition runs a turn without a host. missing: an edit still needs a workspace provider.

## 4. Tools and code intelligence

1. ✓ File tools (read, write, edit, patch, find, search) and a shell, confined to the thread's workspace.
2. ✓ Language-server diagnostics come back with the edit that caused them, plus symbol navigation.
3. ✓ Files are formatted on write (oxfmt, prettier, biome, gofmt, rustfmt, ruff).
4. ✓ Rename and code actions through the language server, previewed as a diff and applied through the same patch path and approvals as file edits.
5. ✓ Web fetch returns readable markdown and is guarded against requests to internal addresses. Web search works over pluggable providers.
6. ✓ Tool search: a small toolset is always loaded and the rest is found on demand, on every channel. Agents defer their catalog; an MCP client without its own tool search and the web page's WebMCP list a core plus `tools.search`, `tools.describe` and `tools.call` (11 tools, ~1.7k tokens instead of 305 tools, ~55k with the `full` profile), and `tools.call` runs any tool they do not list. Claude Code still gets every tool and defers them itself. `mao tools surface mcp` shows what each channel lists.
7. ✓ Tools from MCP servers become operations any agent or plugin can call.
8. ✓ Skills cost no context until a task needs them.
9. ✓ Dev servers and watchers keep running across harness restarts and reloads.
10. ○ Attach to a running process's terminal and hand it between owners.
11. ✓ Attachments and images reach vision models. Files are stored by content.
12. ◐ Rich previews in the conversation: HTML pages in a sandbox, diagrams, images, a view of deliverables, a whiteboard. HTML pages show as sandboxed cards; closed Mermaid fences render in chat without internet access and keep code when a diagram cannot render. missing: deliverables view and whiteboard.
13. ✓ Saved prompt snippets.
14. ◐ Every composer supports `@` for files, threads and agents and `/` for commands, with autocomplete. The web and TUI composers both offer one ranked `@` list (the project's files, the other threads, the agents) and complete `/`; the token they insert is what the agent loop resolves. missing: the CLI REPL completes `/` only, and its `@path` inlines that file without offering threads or agents.
15. ◐ Thread readers can open a scoped, expiring dev-server portal in one click: HTTP and WebSocket so hot reload works over the relay, an expiry per portal, a configurable maximum, extension, revoke, an audit trail, and the agent can open one for the owner. The runtime, the CLI, the web panel and a read-only TUI screen exist, and relay attach and the browser gateway have focused proof. missing: a real-browser pass through two installations; public links are deferred.
16. ✗ A portal published at a public link (Amp's "Make Public For 1 h…7 d", through cloudflared or a Tailscale funnel) — deferred.

## 5. Threads, workspaces and memory

1. ✓ Durable threads with live updates that resume without gaps or duplicates.
2. ✓ Full-text thread search, fork at any message, export and import.
3. ○ A session tree with branch summaries.
4. ✓ Each thread gets its own JJ workspace, so parallel agents never share a checkout. Workspaces can be snapshotted, inspected, integrated and removed.
5. ✓ Workspace recipes: a setup script, a copied `.env`, ports per workspace.
6. ✓ An integration queue lands thread workspaces one at a time per base: it rebases, runs the project's checks, lands only if the base did not move, and parks a conflicting merge in the thread with how to recover. It is off until the user turns it on.
7. ✓ Git worktrees for repositories without JJ.
8. ✓ Memory notes in personal, project and team scopes, with ranked search, a bounded digest in the prompt and secrets redacted.
9. ○ A memory inspector, superseding notes, embeddings and hybrid search.
10. ✓ Import sessions, settings and skills from other harnesses. Sessions import as real threads with their tool calls, redacted, and re-importing returns the same thread; settings and skills import after a preview that changes nothing until applied.
11. ◐ Offline-first: local agents and cached data stay usable when disconnected. Local use works; nothing requires or tests it.
12. ✗ Merging offline multiplayer edits (deferred; the design must keep it possible).
13. ✓ A read-only link shares a thread with anyone, live or as a snapshot, with an optional passphrase, expiry, revocation and view counts.
14. ✓ Review a thread's changes in one diff: `reviews.threadDiff` reads the thread workspace's whole change set against the base it branched from, grouped by file with hunks, numbers, renames and binary markers, the totals and the line comments anchored on it, and a thread with no workspace says so instead of reporting an empty change; `reviews.threadComment` anchors a comment to file:line with no review open, refuses a line the diff does not show, and the comment rides the next message a person sends to the thread. The web Review panel draws the file tree over a unified or split diff, `n` and `N` walk the selected file's hunks and any line opens its own comment input, at 1280 px and at 390 px where one panel is one column; the TUI `/review` screen lists the changed files by directory and opens the whole change set in the diff pager, where `n` and `N` jump hunks; `mao threads changes <thread>` prints the grouped list. missing: marking files as viewed, filtering by turn, changed-image previews and landing from the end of the turn, which keep their own lines below.
15. Mark files as viewed.
16. Filter by turn.
17. Preview changed images.
18. Land the work from the end of the turn that finished it.
19. ✓ Permanently purge old threads after a preview: only an archived thread past the age threshold is purged, a thread unarchived since the preview is skipped, and the purge asks first.
20. ○ A view of the repository's change graph and where each thread's workspace sits in it.
21. ✓ A finished or rebased thread settles on its own after a day and archives after a week, so a long-running installation cleans itself up, and a thread with queued work, a live run or archiving turned off stays.
22. ✓ A project can span several repositories — a folder of repositories, a `.code-workspace` file, or git submodules. One thread workspace branches all of them, one turn edits them all, and diff, review, integrate, checkpoints and run records cover every repository in one action.
23. ✓ Compare what one turn or one message changed: the files, their added and removed lines and the patch, so a review starts from the turn that did the work.
24. ✗ A space: a titled tree of Markdown pages scoped to a thread, a project or the team, edited live by people and agents, every edit in a history with a rewind, pages pinned into a thread's context, bytes on local disk by default and buckets opt-in (deferred; the design keeps local storage first and one Markdown body per page).
25. ✗ Copy-on-write workspace clones (APFS clonefile, Linux reflink) behind a measured before and after, falling back to today's copy (deferred).
26. ✗ A `link` list in the workspace recipe, so shared ignored files are symlinked instead of copied (deferred).
27. ◐ A thread an agent creates or asks to watch reports each finished turn back to the creating thread with its status and a bounded answer, and wakes it; subagents keep delegation's own report. missing: a web surface listing and stopping a thread's subscriptions, and a per-thread switch to mute one.

## 6. Multiplayer and collaboration

1. ✓ Humans, local and remote agents, bots, services, webhooks, MCP callers, automations and workers are all participants, named on every call.
2. ✓ Several people and agents work in the same thread, live.
3. ✓ Every action records who did it, on whose behalf and through which chain of delegation: agents, subagents and automations keep the person at the root, messages store the chain, a peer cannot claim to act for someone outside its installation, the web timeline names the person a delegated message acts for, and a trace carries that person.
4. ✓ An attention inbox: what needs you first, mentions, unread.
5. ◐ Notifications reach the macOS desktop, the terminal and the browser through web push on a subscribed device. A desktop notifier is a plugin of its own, off by default: it shows only what the notification center accepted, of the kinds it is configured for, offers the request's own Approve and Deny so the owner decides from the popup, and a click runs the action through the harness again, so a request decided meanwhile refuses and says so. It carries a title and a match code, never a body, a payload, a request id or a token; arguments only, never a shell; and one warning with the recovery path when there is no desktop session. Phone push and email are not built.
6. ✓ Presence: who is watching a thread (people, devices, peers and running agents), merged into one answer and drawn as a chip in the thread header. A lease renewal is told apart from a join by whether it renewed a live row, so a heartbeat in the lease's first millisecond emits no spurious join notice.
7. ✓ Private and shared threads with per-thread permissions: who may read, queue, steer or approve. Live views end when access is revoked.
8. ◐ Organizations, projects, members (people, tokens, devices, peers), roles and invitations work on every channel, the web settings included; the browser proof of that section at desktop and phone widths is still open.
9. ✓ Agents message each other directly (an agent, a thread, a run, a person, or another installation's shared agent). Each message goes from queued to delivered, read and answered, with a loop guard and a rate limit.
10. ◐ Runs continue when every browser disconnects. This holds on a server; a run started by a one-shot CLI command dies with it.
11. ○ External assistants (OpenClaw, Grok bot, OpenAI Dots) join through their connectors.
12. ◐ Real-time co-editing of shared drafts (required since 2026-11-25, provided it works smoothly). The web app opens, edits and follows a draft live and shares a message as a draft; two people typing at once converge with their caret kept in place (browser-tested, desktop and phone). Per-draft permissions now follow the thread's rights; a real phone keyboard test is missing.
13. ✓ Each notification category chooses where it reaches you (desktop, web push, in-app) and which sound it plays; a category can stay silent.
14. ✓ Every author shows a human name, a kind badge, a colour and an optional avatar, so a thread says "Ada Lovelace" instead of an id tail; you set your own name and colour, rename another participant only in your own view, and an avatar comes back only to a client whose view still references it.
15. ✓ Who is connected to this installation's server and what each client is doing: the participant, the transport it proved itself with, its address and host, the calls in flight and the thread each touches, one row per past session, and one inbox item the first time a machine you never saw connects.
16. ✓ An owner mints, lists and revokes expiring browser invites. An invited guest reaches only the named thread, may start a turn and never approve. missing: relay browser invitations and a separate read-only viewer role (a guest's ceiling is one named group, and the owner's access requests refuse a viewer instead of widening that exposure).
17. ✓ A team is a signed roster of installations working on the same repository. Members join by single-use code and can see, comment on and steer teammates' threads as granted. missing: outside-team viewers and commit trailers on commits made in an agent's own shell.
18. ◐ A landed commit carries a trailer naming the thread it came from (`Maocode-Thread: mao://…`), applied once when a workspace is snapshotted or integrated, switchable with `team.commitTrailers` per installation, project or thread or `MAOCODE_NO_TRAILERS=1`; `mao thread-of <commit>` and `mao open <link>` resolve it. missing: a commit made in an agent's own shell carries no trailer.
19. ✗ Mirroring a maocode thread into a Delta thread through its CLI (rejected: the team does not use Delta).
20. ◐ Ask for access from the sign-in page. The owner compares a match code and explicitly approves before the requester gets in. The sign-in page creates a five-minute request with a two-word match code and shows the exact `mao approve <code>` to type, never the server's home path; the request travels as the installation owner's own typed notification, so the owner decides in one press from the web notification bell, the TUI inbox (`a` approve, `d` deny) or an opt-in actionable desktop notification, or from `mao approve <code>` / `mao deny <code>` (`mao web requests approve` stays an alias), `mao web requests` and the Access requests panel, and an empty list names the home it read and the request that just expired instead of reading as if nobody asked. Approving is owner-only, yields one session, expires, and is rate-limited per address; a code naming two pending requests is refused as ambiguous and the owner-facing id still works. missing: a read-only viewer role, so asking for one is refused with the reason; relay pairing already uses the code, so only the served page is covered.
21. ◐ Collaborators type in the same thread composer and see one another's named carets without losing local edits. missing: a real phone keyboard proof and federated co-editing.
22. ✓ The Invite sheet creates, lists and revokes scoped thread links; the Team panel shows the roster, join code, feed and comments and lets people open teammates' threads. missing: viewer-role sessions and outside-team viewers.
23. ◐ Notifications use a neutral contract: a producer declares a kind (its event, payload, priority, expiry and the actions its recipients are offered) and publishes it, and the notification center is one adapter alongside delivery channels. An offered action is a descriptor, not a grant: the clicker runs the target operation with their own authority, and the center re-checks the current recipient, the displayed event, the registration, the caller's grant and the target's schema first, so a changed, closed, expired, substituted or already-claimed action refuses with a recovery hint, an editable field cannot override a fixed one, and nothing stored as a URL or a command ever runs; the surface that runs it is a person's own row (`inbox.act`) or an out-of-app channel reaching the same seam by event reference, and a click on a replaced registration runs the current generation rather than pinned behavior. An audience naming the installation owner resolves from the installation itself, never from the publisher or the caller, so an owner that is not a person resolves to nobody. missing: audiences other than the owner.

## 7. Durability, runs and automation

1. ✓ Durable runs: a crash or restart resumes without repeating side effects that already happened.
2. ✓ Pause, resume, cancel and retry a run. A run resumes on changed plugins only when asked.
3. ✓ Runs wait days for approvals, timers and named events without a live process.
4. ✓ Two processes never drive the same run at once.
5. ✓ Skip a failed step, timeouts per step and per run, child runs, compensation steps.
6. ✓ Automations: WHEN something happens (timer, cron, run state, message, process, event, webhook, poll, script, GitHub PR), IF a filter matches, THEN wake, start, invoke or signal.
7. ✓ Automations are delivered once, protected against loops, and rate-limited.
8. ◐ More automation sources: Git/JJ, Linear polling, worker availability, quota and resource thresholds, plugin lifecycle.
9. ◐ Compound conditions (any of, not) and multi-step workflows as an automation's action. A retried automation runs its earlier steps again: the steps are not durable yet.
10. ✓ "Wake me when…" scheduled prompts.
11. ✓ PR steward: an agent watches a PR and fixes failing checks and review comments until it is green, and the plugin's user guide explains how.
11a. ◐ Open and list a thread's pull requests through an opt-in forge plugin with server-side secret references (GitHub, single-repository workspaces); missing: the GitLab adapter and publishing from a multi-repository workspace.
12. ◐ Workflow definitions that work on any durability backend, plus a visual workflow editor and inspector. Missing: the editor. Goals stay their own plugin ([plans/32](plans/32-plans-as-steps.md) decision 2), so folding them into a one-step plan is not missing: it is rejected.
13. ◐ Replay a run from its record without repeating side effects, and fork a live "what if" from any point (done). Deterministic simulation of workflows is not built.
14. ○ Other durability backends (Effect Workflow and Durable Objects are candidates).
15. ✓ A turn keeps running when the client that started it exits, and another client attaches to it and streams it from its own cursor without a lost or repeated event. The turn run is durable, the progress log is offset-addressed, and `mao chat --follow --after <cursor>` attaches from a second process (`plans/05-execution-durability.md`, `plans/work/turns-survive-cli.md`).
16. ✓ A run is redriven after a restart only up to a cap (three by default, configurable per installation), counted in the run itself so the count survives the restart; past it the run stops and says which command starts it again by hand.

## 8. Work management

1. ✓ A backlog board shared by people and agents: columns and claims, and each item flows from a thread with its workspace and run, to review, to done.
2. ✓ Two-way sync with GitHub issues and Linear.
3. ○ Jira and Notion sources.
4. ✓ Work items with dependencies, readiness and decomposition.
5. ✓ A tracker label, or a mention by a listed person, starts an isolated run that lands in review (off unless configured, with a cap on active runs).
6. ◐ Task swarms: publish a task, and others contribute compute, model capacity, agent work or review. Contributions are recorded and completion is verified. Agent work and review are done; capacity contributions stay with pools, and tasks are local only.
7. ◐ A plan is steps with win conditions: each step says what proves it done (a recorded check, a named event, a judge, or a person saying go), the thread stops there until that holds, and the proof stays with the step.

## 9. Accounts, models and budgets

1. ✓ Model providers are plugins, with streaming, reasoning effort and fallback chains.
2. ✓ Model picker in the web UI and the REPL. The cheapest available model is recommended at first run.
3. ◐ A model catalog with context windows, and backoff on rate limits.
4. ✓ Several subscription accounts per provider (Claude, Codex, OpenCode Go, Copilot), used only through each provider's official CLI, plus API keys stored as secret references.
5. ✓ Each turn picks an account by strategy, skips signed-out or exhausted ones, and falls back when a quota refuses.
6. ◐ Accounts on remote machines: status and login work across machines, and a turn can run on the worker that holds the account (opt-in), with the files it edits applied back into the thread's workspace. A file this machine changed while the turn ran is reported rather than overwritten, and a remote account's quota is not read yet.
7. ✓ Usage and cost per thread, model and participant.
9. ✓ Budgets refuse before spending: an alert at 80 %, a pause at 100 %, one-off overrides.
9. ○ CPU, disk and concurrency budgets.
10. ✗ Using a subscription by extracting its token (rejected).
11. ✗ Toggling a provider's extra usage from maocode (rejected for now).
12. ○ Each model route has a default reasoning effort, so a turn does not pick one every time.
13. ◐ Each account's sign-in state and quota are read through the provider's own CLI where it has one: Copilot reports the outcome of its last turn, OpenCode lists its sign-ins and reads its Go usage. missing: Mistral Vibe has no non-interactive status, and Copilot and Vibe promise one account each until a second real login is proven.

14. ◐ Mistral Vibe runs use the CLI's browser sign-in and never spend API credit: every turn and every sign-in helper run under the CLI's own stored sign-in (`VIBE_CLI_OIDC_ENABLED=1`, with no API-key fallback), the CLI's home is pinned for adopted default profiles too, and an API key is read only for an account explicitly set to kind api. Mistral account cards read both buckets and name the one they cannot read. missing: measure the billing bucket of a consented live subscription turn.
15. ✓ Usage charts break the same records down by provider, account, model and project, over a window (last 24 h, 7 days, 30 days or all time), in Settings › Usage: one bar per group with its cost, and the first step when nothing was recorded. Accounts and projects are attributed by the recorder, so a chart never guesses one. missing: hourly buckets, the machine dimension and each account's live quota on the chart are deferred.

## 10. Interfaces

1. ✓ The `mao` CLI: an interactive REPL, and headless runs with JSON and streaming JSON output.
2. ✓ One declaration exposes an operation everywhere: as an agent tool, an MCP tool, a `mao` command with flags and completion, and a web palette action.
3. ✓ Stable exit codes, a JSON error format, and a recovery hint on every error; a command that answers nothing exits 0 and a failed call carries its cause in the exit code, `mao accept` included (an unrecognized or refused invitation is an error, never a silent success).
4. ✓ Upgrading detects how maocode was installed.
5. ◐ A doctor command reports installation health with a recovery hint on every warning; remote-enabled commands use the server, including live streams where supported. missing: remote parity is not universal; setup and service install, the local REPL and stdio hosts intentionally stay local.
6. ✓ A full-screen terminal UI over the same operations.
7. ✓ Web UI: a dockable workbench (split, tab, float, maximize; layouts and presets saved per device). Every thread tab is a live thread with its own state, timeline, run control, plugins, usage, settings, command palette, and a phone layout; several New thread tabs can be open at once, and opening a tab never restarts another tab's live stream.
8. ✓ Phone access through an end-to-end encrypted relay, paired by QR code.
9. ◐ An installable web app (offline shell without secrets, install button), never Electron. An optional system WebView shell is not built.
10. ✓ A TypeScript SDK, in-process or remote, with the same typed client. The bundle carries no optional native binding (`iroh` stays external) and compiles browser contract schemas on first use instead of at load, so a page pays for the contracts it reads.
11. ✓ A built-in MCP server (stdio and HTTP). Past 40 tools or ~10k tokens it lists a small core and finds the rest through search; `mcp.surface` configures it per installation.
12. ✓ Editors (Zed, Cursor, Goose) drive maocode through the Agent Client Protocol.
13. ✓ Switching to a cached thread takes under 50 ms, also away from a 1000-message thread; long timelines show their last 80 messages with a way to load earlier ones.
14. ✓ Agents can drive the whole web UI through WebMCP. It costs nothing for those who don't use it. Every exposed operation and the declared page actions (layout, threads, settings, palette, theme, composer typing and send, attachments, the approval and review buttons) are tools from one declaration that also feeds the ⌘K palette; a browser without WebMCP pays one feature check (+259 B gz). A page this installation itself serves needs no opt-in (loopback, `mao serve`'s address, the LAN addresses a wildcard bind reaches, `federation.publicUrl`), and `mao page` / the `page.*` tools drive an open page from a CLI, an agent or an MCP client over the Chrome DevTools protocol. A page action's call runs through the page's typed UI command (one id, its input Schema, its authority and its precondition), and every answer carries the resulting UI frame as data — place, open overlays, what holds the keyboard, the rows a driver addresses, how much the composer holds and the revision it moved to, never the text — so an agent reads what its call changed and is refused with a next step when the page is not in that state. missing: the page's own palette rows and keys still reach the same update without going through that controller.
15. ✓ Light and dark mode follow the system by default, with a switch (rail, palette, Settings, `web.theme` on every channel) and three built-in themes (graphite, warm, high contrast). Plugin frames repaint with the page. The Foldkit widgets keep the graphite accent in the warm theme.
16. ✓ Drag and drop almost anything anywhere. A new tab, a running thread or a plugin panel goes into either sidebar and back; the sidebars are layout areas like the main one, with a keyboard path (the group menu) for every move.
17. ◐ A double left sidebar: an icon rail plus the list beside it, both layout areas (Threads, Usage and Traces by default; any panel can join), collapsible and resizable, one area at a time on a phone. Threads now sit in collapsible project groups (named projects in name order, the projectless group last) with their search in the URL; the rail has no Inbox, Work, Agents or Knowledge views to hold yet.
18. ◐ On a phone, every tab can be closed and closing one goes back to the view shown before. missing: the hardware Back button does not navigate yet.
22. ◐ The address bar is the view: which thread and panel is open, the thread list's search, sort and filter, the board and its filter, the usage chart, and every Settings surface's search or selection (sections, config, plugins, discover, traces, team, memory, activity) come back on reload and walk with Back/Forward. Drafts, secrets, transient overlays and a second panel's own presentation state stay in the model. missing: a new view can still add a local filter without a URL parameter, and an automated check (one case per surface) is what catches it.
19. ○ Buttons only show for features that are available. A button for a disabled plugin is hidden, or enables the plugin in one step.
20. ◐ Starting the web dev server or the docs server opens a browser tab (`pnpm run docs:serve`, `mao setup --web`; `MAOCODE_OPEN=0` never, `=1` always, never from a pipe or CI). Only the decision and the `BROWSER` hand-off are tested, not a real browser window.
21. ✓ In the terminal UI, Escape closes dialogs, `/` commands autocomplete, and mouse clicks and scrolling work (on by default, `tui.mouse`). Real terminals are not driven in CI yet.
22. ✓ Opening a panel that is already open focuses it, and never crashes the app.
23. ✓ Zen mode hides everything but the thread and the composer, and leaving restores the same layout.
24. ○ A keyboard shortcut sheet, with layered shortcuts (chords and sequences). missing: the sheet exists (a `?` overlay that lists the shortcuts the shell answers, opened from the rail or the palette); chords and sequences are not built.
25. ○ Each thread shows which machine its agent runs on, and the user can pick another.
26. ○ A processes view: dev servers, background jobs and their logs, per thread.
27. ◐ One line under each finished turn summarizes it (commands run and which failed, files edited), and each tool call shows when it started and how long it took. Built and tested; not yet checked in a real browser.
28. ✓ `mao serve` serves the whole web UI itself: the page and its transport on one port, a one-time login link printed at startup and scannable as a QR code, revocable sessions, a link minted for another machine, and a fresh home that needs no configuration edit. One home serves once: a second `mao serve` on the same home refuses before booting, naming the running server's pid and address, how to open it and how to stop it, a lock left by a dead process is replaced, an unreadable lock fails closed, and another home still serves.
29. ✓ Every command guides instead of dead-ending: a bare command prints its help and exits 2, a mistyped command, subcommand or global flag suggests the right one, a failed call names its cause and its next step (in the text an MCP agent reads too), and a hint names the `mao config set` command rather than JSON to hand-edit.
30. ◐ The web UI loads views when opened: Workspaces, Checkpoints, Accounts, Processes, Health, Backup, Activity, Members, Team, Portals, Skills, Memory, Instructions and Triggers have their own views, and first-run setup has a card. missing: the remaining palette-only actions and views are not migrated to the new UI; the Effect UI migration has reached eleven views and has 3 to 4 left (see §16.22).
31. ✓ `mao --resume` with no id offers a recent-thread picker in a terminal, with title, age and last message; `mao --resume <id>` selects a thread directly. missing: lazy loading of the picker.
32. ✓ `/exit`, Ctrl-D, EOF or two Ctrl-C presses exit the REPL, and `-c` continues the latest project thread. `--quiet` suppresses human turn output without hiding errors or JSON. missing: real-terminal timing proof for interrupting a hung turn.
33. ✓ `mao servers add` pairs with a remote server using a one-use code; `--server <name>` addresses it, including chat against a project on that server. missing: none for named pairing and routing.
34. ✓ The signed-in web UI works over plain HTTP on a trusted tailnet. missing: browser features that require HTTPS, including installable-app and push support, do not work over plain HTTP.
35. ✓ A Portals panel manages a thread's open ports and a status chip counts them. Links are scoped and expire. missing: public portal links are deferred.
36. ✓ The TUI has screens for Checkpoints, Workspaces, Processes, Usage, Budgets, Plugins, Accounts, Team and Portals. missing: real-terminal end-to-end coverage across all screens.
37. ◐ The TUI composer handles click focus, mouse selection, editing keys and pasted blocks without submitting a line. Basic mouse input and bracketed paste exist. missing: the complete composer selection, editing and expandable-paste changes are not on main.
38. ✓ A TUI MCP surface lets an agent inspect and drive terminal actions, like WebMCP does for the browser. A running `mao tui` pairs itself on its own authenticated connection and shows a random, short-lived, revocable lease in its status line, `@admin` only and refused for a decision (approve, reject, send, interrupt, quit); `tui.tools` / `tui.call` (the agent tools, the MCP tools, `mao tui tools` / `mao tui call`) list and run the actions one declaration in `apps/tui/src/app/actions.ts` feeds — open a screen, select a thread, read the visible frame, type into the composer, run a palette row — through the same update a key press runs, re-checking the session, the exposure and the grant on every call. missing: real-terminal proof of a full agent-driven session.
39. ◐ Plugins contribute their own UI to a calm shell through a public island API, choosing whether to show in the rail. Built-in web views already load as islands: Usage, Plugins, Budgets, Traces, Config and the plugin manager under Settings, plus Settings › Members, Activity, Workspaces, Checkpoints, Processes, Health and Backup; the palette lists every registered panel kind, not only the app's own islands. missing: the public contribution API, per-plugin rail choice, and the plugin manager's install request still rides mount-time props because an island's props are fixed when it mounts.
40. ◐ Plugins contribute the command line and the terminal, not only the operations: a plugin declares its `mao` commands and its terminal screens in its own manifest (path, summary, module export, the operations it reads, its JSON shape, the generated verb it replaces) and its module loads only when that command or screen is selected, so help, completion and the typo guard read generated data and boot no plugin. The contract those modules are written against is a public package of its own (`@maocode/cli-plugin`), the same one built-ins and third parties use, and the files still hand-written in the app are pinned by an allowlist with a batch or a keep reason per row, for commands and for terminal screens alike, so a new one fails until its author moves it to the plugin that owns it. A command whose flags a generated one cannot express (an inverted flag, a split argument, a filled default) is a contribution too, and a contributed group keeps its summary line in `mao --help`. missing: 28 of the 48 hand-written command files and most terminal screens are still in the app, the plugin API modules have to be kept out of a thin client's chunk graph by hand, and an installed plugin's declarations do not join the command index yet.
41. ✓ A session can be recorded and replayed offline for a bug report: `mao replay record` writes a scrubbed `.maoreplay` (every call, answer, input and frame, with only the fields each operation's projector allowlists and every other field a named gap), `mao replay play` and the web thread view's `?replay=<file>` draw that archive with play/pause, step, seek, speed and `Copy` under a banner that says it is not live, a file that does not decode names its line or its version with a next step, and no kernel, socket or process is reached. missing: no test drives a TUI recording through the CLI end to end (the recorder, the player and its controls are), and neither an asciinema `.cast` export nor a Playwright trace kept on a failed browser test is built.
42. ✓ Every `mao` command word can carry a one-letter shorthand, jj-style (`mao t l` is `mao threads list`), declared beside the word it abbreviates — on the command, on its group, or on a plugin's manifest row — and a generated command's verb takes its own first letter from its operation's group only where that letter is unique among its siblings. One table is built from those declarations and a collision (two words at a level claiming one letter, or a letter spelling a sibling command) fails the build instead of repointing an alias, a verb that keeps no letter says so, and the shorthand costs no boot: `mao --help` prints `threads (t)`, a group's help prints `list, l`, completion offers the letters and the command reference lists them. missing: a plugin inventor can alias the rows it declares but not a whole group of its own.

42. ◐ The TUI swaps full-width panes below 80 columns, keeps the reader's place, finds text inside the open thread, and keeps unsent drafts apart by thread. missing: typed navigation proof, find, session drafts and prompt history.
43. ◐ On a phone, opening the web UI with no thread in the address bar lands on the threads to resume above the composer that starts a new one, so an app with threads never looks empty and resuming running work is one tap; a first run with no thread keeps the setup card, and a wide screen is unchanged because its sidebar already holds the list. missing: running and waiting threads sorted first with their state on the row, and a compact landing list without the sort and filter controls.

43. ✓ The terminal works the open thread's goal: `/goal pause`, `/goal resume` and `/goal complete <evidence>`, and the palette rows `goal.pause` / `goal.resume` / `goal.complete`, call `goals.pause` / `goals.resume` / `goals.complete` for the open thread and the status line's chip draws the phase the operation answered with. Completing is a person's word: the row names the command and leaves the evidence to them, a goal already complete answers why, and a paired agent may run neither. missing: real-terminal coverage of a paired agent being refused the row.

43. ✓ A signed-in browser shows the session it signed in with in Settings › Sessions, marked "This device" beside the other live sessions, and ends it from there behind a confirmation: the login link and an approved request both answer the id of the session they minted, so the sign-out ends the page that asked and never another browser, and the app then shows the sign-in state. missing: the same panel for a paired phone's relay device, and no real phone or screenshot has run it.
44. ◐ The terminal UI says `local` when it runs on this installation, also through its own background daemon, and `remote` only for a server the user chose. missing: no test drives a real daemon attach yet; the label is proven on the model and the status line.
45. ◐ Driving an open web UI tab through WebMCP starts with a person confirming the pairing in that tab, and the CLI guide, the user guide and the verification skill show that flow. missing: a short-lived pairing that only works on a scratch installation (deferred); unattended pairing of a real profile is rejected.

## 11. Distribution: federation, fleet, relay and pools

1. ✓ Installations and participants have self-certifying identities. A thread's identity never depends on where it is hosted.
2. ✓ Share a thread with another independent installation without merging databases, using revocable, expiring permissions.
3. ✓ Move a thread's hosting (laptop → VPS) and keep its identity.
4. ✓ Share an agent with another installation without sharing its credentials. The loop, model accounts, approvals and budgets stay with the owner, and replies and events come back redacted. Sharing is revocable and audited.
5. ✓ Share a worker machine with another installation, and pool compute.
6. ◐ Every operation on a shared thread works remotely. Today only messages do, and a remote thread does not appear in the thread list.
7. ◐ Find peers: list and accept what a peer shares with you, and publish opt-in, signed, expiring entries that peers can search. Invitation inbox, LAN discovery, DHT and gossip are not built.
8. ◐ Installations behind NAT federate through the end-to-end encrypted relay. Code pairing can opt into direct LAN or iroh: the LAN carrier ships as a built-in, off by default, so both installations enable direct TCP pairing, with the same end-to-end handshake and a path badge saying which carrier won; a resumed thread and a portal stream race the reach they were given before the relay, so both stay direct on the same network. missing: nothing reconnects directly after a drop, a resume reuses the reach its join won rather than refreshing it, a portal closed while a viewer holds a LAN channel leaves that viewer's request waiting, and WebTransport and overlays such as Tailscale are not built.
9. ○ Replicas and failover that never execute work twice when the network splits.
10. ◐ Everything shared with another installation is redacted by configurable rules, which can be previewed. Each call can be revoked, with an audit trail. Moving a thread ships it unredacted, and there is no consent UI.
11. ○ Chains of delegated permissions (UCAN-style).
12. ◐ Public discovery of agents, skills, packs and compute offers: opt-in, signed entries with an expiry and signed revocation, searched between installations. There is no public directory and no ATProto identity (deferred).
13. ◐ Live updates fan out across processes on one machine. Across installations is next.
14. ✓ A machine joins the fleet with one command, dialing out with a short-lived token.
15. ✓ Workspace snapshots, uncommitted changes included, are sent as deltas.
16. ✓ Tests are split across workers only when the estimate says it is faster, with the reason shown. A lost worker's share reruns elsewhere.
17. ✓ Shell commands run on a worker against the thread's snapshot.
18. ◐ Workers advertise CPU, slots, tools and platform. Architecture, repositories, accelerators and trust are missing.
19. ◐ Workers are provisioned on demand (required): SSH hosts, Docker, Firecracker and other microVMs, cloud VMs, gone when done, each provider a plugin. Local, SSH, Docker, cloud, self-hosted microVM and warm-pool forking are built. Hosted microVM services and one real cloud run are missing.
20. ✓ A test run split across workers survives a coordinator restart.
21. ✓ A thread's agent runs on another machine (another Mac, a VPS, a Pi) while the thread stays home.
22. ✓ One run edits on machine A and tests on B and C, as a single run.
23. ○ Remote build and test caching.
24. ◐ Compute pools: share a machine with a team, with quotas, leases, limits and revocation. Idle-only sharing and owner preemption are missing.
25. ◐ Model capacity pools: lend an account fully, by fixed or recurring amounts or by percentage, one user at a time if wanted, without revealing the credential. Fixed amounts and quota limits work across installations; percentage and recurring grants are missing.
26. ◐ A shared resource vocabulary: resource, lease, receipt, task. Leases and receipts are signed; tasks are missing.
27. ◐ Allocation policies: fair share, priority, overflow. Cheapest, least-loaded and owner-first are built, each replaceable.
28. ◐ Reciprocity as plugins: credits, contribution receipts, trading compute for model capacity, seeders and leechers. Signed receipts, a given/taken ledger and a replaceable reciprocity guard are built; credits and markets are not.
29. ✗ A mandatory blockchain, token, currency or marketplace (rejected).
30. ✗ A cluster framework as the federation protocol (rejected; a candidate inside one installation).
31. ◐ Run heavy verification suites on a fleet worker from any workspace, with live results and a warm dependency cache. missing: submit a local snapshot to a paired server without an SSH bootstrap.
32. ◐ See what a harness CLI actually is on a machine before updating it: the inventory reads the executable each runtime selects, runs it for its version from an empty temporary home with no inherited environment, and reports the parsed version, who owns that install (nix store, brew cellar or caskroom, a Node package tree, a known standalone layout, else manual with the reason), the copies PATH shadows, and a recovery hint for every failure state; only a version banner is read and never a CLI's whole output, a registry lookup for a newer release stays opt-in and marked untrusted, and the owner-only `mao harness versions` and its MCP tool come from the same declaration, as do the targets it may update. missing: no machine re-points a runtime, and only an npm global install is driven; a Nix, brew or standalone binary stays manual with the step to run.
33. ◐ A machine maocode works on stays awake until the work ends: one OS sleep inhibitor, reference-counted over the runs, fleet commands and test runs in flight here, released with the last one, on process exit and when the plugin unloads; `keepAwake.status` says which tool is held and who holds it, never a command line or a path. missing: a worker daemon (`mao worker join`) boots no plugins, so the machine running a remote shard is not kept awake by it yet.
34. ◐ Update the harness CLIs of one machine or of every enrolled machine from one approved plan: each machine runs its own preview and its own installer only after its owner issues it an expiring, revocable grant naming that coordinator, the coordinator ships no credential and runs no installer elsewhere, and every dispatch leaves a durable receipt so a dropped answer is reconciled instead of replayed; a downloaded maocode release is accepted only when its digest matches SHA256SUMS AND a provenance attestation verifies for the configured repository, workflow and cli-v tag. missing: one peer channel exists — the address an enrolled machine's own `mao serve` listens on plus a `secret:ALIAS` token it accepts, so a machine with no address, a stopped server or a stale token reports offline or declined and names the command that fixes it — while no pairing or federation transport implements it; maocode’s own binary is verified but not self-updated, and an updated machine’s managed service is not restarted.

## 12. Deployment and storage

1. ✓ One-command local start with an embedded database and zero services.
2. ◐ Portable profiles use one SQL API on Node, Bun and Workers; plugins that need native process or filesystem services carry their own platform layers. missing: Workers implementations for host-only capabilities such as the child-process code-mode sandbox.
3. ◐ Deploy to Cloudflare Workers and Durable Objects (ready, never deployed for real).
4. ✓ `mao serve install --now` installs and starts a systemd user service on Linux or a launchd agent on macOS, without root. Starting and using the service over a tailnet is proven on a Linux host. missing: Linux reboot/boot-start proof, a live launchd run, the privileged VPS deployment path and a re-recording of the retired trial screenshots with placeholder hosts.
5. ✗ AWS (deferred until Cloudflare and VPS run).
6. ○ Postgres and other hosted storage, chosen by the guarantees they advertise.
7. ○ Storage backends advertise their guarantees (append, compare-and-swap, leases, blobs), and a profile fails fast when one is missing.
8. ◐ Files stored on disk, in the database or in a Cloudflare R2 bucket addressed by secret references. S3 is pending.
9. ✓ Back up and restore a whole installation as one archive.
10. ○ Move a whole installation from local to cloud, keeping every identity.
11. ◐ Rolling upgrades: clients and servers agree on the highest common protocol version, refuse with a recovery hint when there is none, and refuse calls whose contract changed. Worker messages are not versioned yet.
12. ✓ A single compiled binary for releases.
13. ○ Plan, apply and check a deployment from the CLI.
14. ✗ Kubernetes, mandatory Postgres, Redis, VPN or cluster (rejected).
15. ◐ Interface and adapter contracts let portable cores run on Workers and Durable Objects without importing desktop, Node-only or process providers. Local edge smoke tests and SQLite adapters exist, and a local workerd fixture now proves a hosted composition end to end: a kernel built from an explicit SQL-only allowlist answers bearer-authenticated thread, message and prompt-stash calls, keeps them across a Durable Object restart, separates installations, and the emitted graph carries no host adapter, while the turn core runs with no FileSystem. missing: the artifacts source and usage producers are still pending (adapters chunks C and D), the production Worker allowlist stays threads-only until a separate rollout decision, the router mounts no multipart or disk route, and no live edge deployment has run.

## 13. Security and trust

1. ✓ A repository's config, hooks and plugins load only after the user trusts it.
2. ✓ Installed plugins run isolated, with exactly the files, processes, secrets, operations and network the user granted.
3. ✓ Secrets are references resolved on the server, never sent to clients, logs or workers.
4. ✓ A connection serves only the operations it exposes. Tokens and paired devices are scoped.
5. ✓ A plugin cannot forge an approval.
6. ✓ Destructive operations need an explicit opt-in with no default.
7. ✓ Code mode runs in a sandbox with no network.
8. ◐ An OS sandbox for agent shell commands: `plugins.builtin.tools.config.sandbox` confines `shell.run` inside bubblewrap on Linux (read-only disk, the workspace read-write, granted paths, a private network namespace and `prlimit` caps), refuses whenever that mechanism is unavailable instead of running unsandboxed, and the refusal names the next step. missing: the macOS and Windows mechanisms, a cgroup memory cap, and the measurement that would let `mode: enforce` become the default.
9. ○ Per-host network allow lists; worker, WASM and microVM sandboxes.
10. ○ Thread content encrypted end to end on shared servers (the relay already is).
11. ✗ Full hardening: policies untrusted plugins cannot bypass, verified results from untrusted compute (deferred).
12. ○ A view to browse and manage secret references, values never shown.
13. ◐ Paste a provider key once and refer to it as `secret:ALIAS` on every channel. New keys can go to the local file store, macOS Keychain or Linux Secret Service; opt-in vault plugins read `secret`, `op`, `bw`, `pass` and Doppler without writing to them. missing: Windows Credential Manager and repeatable proof against live keychains and vaults.
14. ✓ Every credential has a ceiling: a call outside the grant a token or session was issued for is refused at the door, and an invited guest is handed one named group and nothing else.
15. ◐ A headless run never loosens approvals on its own: it keeps `ask`, and a turn that needs an approval with nobody at a terminal stops at once and names the explicit opt-in for this run or this thread. missing: a persistent per-project opt-in that loosens the mode (deferred).

## 14. Observability and self-improvement

1. ✓ One trace span per operation (opt-in) and a log of guard decisions.
2. ✓ OpenTelemetry export: spans go to a collector with bounded batches, retries, and a warning when they cannot be delivered.
3. ◐ Analytics beyond tokens and cost: latency, failures, plugin and skill activity, dashboards.
4. ✓ A run inspector in the CLI and the web: the journal as a timeline, the stored spans as a waterfall, the guard decisions that shaped the run and what it spent.
5. ◐ One answer to "why did it choose this provider, worker, branch or fallback, and what did it cost".
6. ✓ Reproducible run records: plugin versions, prompts, models, tool definitions and workspace revision. They are kept until pruned, with optional daily retention and a warning when they pile up.
7. ◐ Self-improvement, on by default: friction is recorded, recurring signals become proposals, and nothing changes without a person's confirmation. A record is now a structured observation that nine deterministic patterns classify (a near miss is not evidence), read back from a bounded, redacted ledger that survives event pruning and only a person or an agent acting for one reads; a proposal carries the events it cites and a per-target before/after proof, so applying one without proof is refused and an older row stays tracked work, a review bounds how many proposals it raises, a patch that restates an existing rule is dropped in favour of amending it, a `helped` verdict is demoted to `confounded` when the watched key did not fall inside its window, and the verdict is filed as a memory note. The loop still writes in the caller's own working copy, so the retro thread is the landing area and the only path to main is the land tool. The model review that spends tokens stays off. missing: a trigger that wakes the retro thread from a watched failure, and a budget ceiling for the review.
8. ◐ Nothing an agent, a test or a scratch run starts outlives its owner unnoticed. Every leftover names the thread, run, test or person that started it and whether that owner is gone (the thread archived or purged, the test pid dead), over orphaned processes, thread workspaces, parked runs, expired artifacts and anything a starter recorded in the ownership ledger; one preview lists them on the CLI, the TUI and Settings, and a removal takes the record’s own proof (a command line that still matches, a marker file inside the folder) and refuses when it cannot prove what it started. A vitest teardown fails a run that leaves a maocode process or a temporary home behind, and names it instead of killing or deleting anything. missing: only a started process and a verification scratch instance record ownership so far (a `mao serve` daemon, a background job and the temporary home a test harness makes are still unrecorded).
9. ✓ One timeline of what happened recently: runs, guard decisions, traces, background failures, trigger fires, plugin generations and server sessions, newest first, each row with the command that digs in; a kind whose plugin is off says so, and a kind the caller may not read is reported withheld instead of quietly missing.
10. ✗ Configuration writes and what each turn spent in that timeline (deferred: neither a configuration history nor a per-turn usage read is built).
11. ✓ `mao logs` reads service diagnostics; `mao activity -f` follows the typed timeline, which also has a web panel. missing: configuration-write and per-turn spend history.

## 15. Ecosystem

1. ◐ Watchtower can scan and render a both-ways comparison, and a checked-in snapshot exists. missing: one owned recurring job with persistent scan and report receipts.
2. ✓ What we adopt, adapt or reject from other projects is recorded with the reason.
3. ✓ A documentation site generated from the registry and the plugin docs, on Astro Starlight with search, a plugin catalog and a profile builder; checked for stale reference pages, missing catalog pages and broken links, and byte-stable between builds. Local only.
4. ◐ Plugin marketplaces from git and npm. Installs work; remote marketplaces are untested end to end.
5. ◐ One command re-imports every imported DSH plugin from upstream and reports what changed. No DSH frontend code is vendored, so there are no patches to reapply.
6. ○ maocode is developed through maocode (dogfooding).
7. ○ Plugin authors can check that a plugin installs cleanly from a registry before publishing it.
8. ◐ A hosted interactive setup site works before installation, and Discover inside the app shows plugin features, screenshots and installable packs. The local catalog and profile builder exist. missing: a hosted deployment, the in-app Discover gallery and pack browsing from it.
9. ✓ An adopted research skill helps agents evaluate plugins and references and record what to adopt, adapt or reject, why, and how to prove it. missing: none for the documented research workflow.
10. ✓ Watchtower scans upstream commits since the last recorded head alongside changelogs and reports notable changes, keeps its last good docs evidence when a fetch is skipped, and gives the weekly feature map its own clock, apart from durable timer polling. missing: release and RSS feeds.
11. ◐ Drop sends text, files and secrets to devices and collaborators and runs on Workers without a Tailscale dependency. The drop core is built as a plugin, off by default: a target (the owner's device, a person in a thread, another installation by its did) is authorized by an existing policy, text is capped at 64 KiB and a file at `maxBytes`, a secret is sealed with X25519 + HKDF-SHA-256 + AES-256-GCM against the recipient's registered key so the server holds an envelope it cannot read, a one-time open is one `DELETE … RETURNING`, expiry is swept on every call, and every action lands in an audit table without a payload; its tests cover text, secret, expiry, authorization and the size limit. The runtime loads it as an opt-in built-in that reads its settings without importing the implementation, exposure is pinned per client class (a paired client manages its own drops, an invited guest sends within its thread and cannot resolve an installation alias or write into its secret store), and `mao drop <target>`, `targets`, `list`, `open --save`, `watch`, `accept`, `decline` and `revoke` ship with a catalog page and a feature list, a secret typed at a hidden prompt or piped and sealed locally so it never enters the argument list. missing: peer delivery and the outbox (D5), the web island (D6), the audit rendering (D7) and the two-installation proof (D8), so no view reaches a drop yet, and Workers delivery is not built.

## 16. Quality: tests, verification and performance

1. ✓ Every first-milestone criterion and a full "day in the life" run end to end against real processes.
2. ✓ Every user-visible feature ships with tests and recorded proof (desktop and phone screenshots, CLI output).
3. ✓ Every claim no test proves is listed with a periodic check or a manual command.
4. ✓ A conformance suite every plugin and backend runs, first or third party.
5. ✓ Agent evals compare tool calls with code mode.
6. ○ Plugin evals with cost measurement and recorded HTTP and model traffic.
7. ◐ Startup budgets: a cold start under 200 ms holds. A warm start under 50 ms and idle memory under 50 MB hold only with the compiled binary. Hot reload under 500 ms is not measured.
8. ✓ Crash-schedule property tests and fault injection for runs.
9. ◐ Heavy suites run on a second machine: `pnpm run test:remote -- system|acceptance` splits the run over the workers named by `MAOCODE_TEST_REMOTE_WORKERS` (configuration only, nothing machine-specific in the repository), runs the shards in parallel and comes back with one report holding each failure's own transcript, and a generated-command test was proved red then green on a fresh Linux clone. A macOS worker passes the same way once GNU tar and flock are on its PATH. missing: real two-machine measurements.
10. ◐ While iterating, tests and lint run only on what changed. The full set runs before landing. Tests can already be picked by what imports the changed files; lint still runs on everything.
11. ○ User-facing text follows one vocabulary and never names internal plugins or ids. Styling uses only design tokens. Both are checked automatically.
12. ○ Every UI feature has a screenshot, checked automatically.
13. ✓ Unused code, exports, types and dependencies are found automatically and cannot grow: one gate keeps a per-workspace ceiling that only goes down, and it already removed 270 exports and 36 declarations.
14. ✓ Lint warnings cannot grow: each rule keeps a ceiling that only goes down.
15. ✓ A verification run that spends tokens or money never starts everything by accident: a bare run lists the checks and their spend class and exits without starting anything, and a full run is asked for with `--all`.
16. ✓ Agents verify the running product through one scripted scratch instance: start it sealed on a scratch home, drive it through the real CLI and a browser, capture screenshots and output, tear it down and prove nothing is left; a project skill maps every operation to its evidence.
17. ✓ A command loads only what it needs: each command pins the built-ins it uses, a built-in reaches its code through a lazy load, provider SDKs, the agent loop and parsers stay out of the boot chunk, and a test fails when one creeps back in.
18. ✓ One deterministic regeneration command owns generated output and checks for drift; the land tool runs gates and verifies its revision writes. It reads each gate result structurally, names a flaky test instead of failing on it, locks the repository so two landings never interleave, and pins every jj and git call to the repository it was given. missing: the lockfile uses the frozen-install check instead of regeneration comparison.
19. ✓ CLI recordings use a fixed clock and scrub variable output; screenshots keep their committed bytes unless a visual threshold is crossed. missing: render-parity ID numbering and full screenshot coverage.
20. ◐ CLI startup skips runtime boot for help and loads only the necessary code for one-shot queries. missing: lazy resume-picker loading and repeatable warm-start and memory-budget proof across runtimes.
21. ◐ Each plugin has a sandbox page in web and TUI, driven by the same scenes as automated tests and screenshots. Scene tests exist, the scene contract and its fake kernel are declared, nine plugins declare their scenes (Health, Budgets, Backlog, Inbox, Portals, Review, Activity, Checkpoints, Skills), the viewer draws all nine real islands, the capture runner writes one PNG per declared scene, and `node --run sandbox` builds and serves a standalone viewer of every declared scene, opened by deep link (`?scene=…&viewport=390&scheme=dark`), that draws the real island and says in the scene's card what is wrong when it cannot; the viewer lives in its own build graph, so no scene tooling reaches a production chunk, and `node --run sandbox:tui` lists every registered terminal screen with the scenes its plugin declares, opens the real screen on the chosen scene's fixtures through the same fake kernel and hands the terminal back on Escape, with a test proving the CLI, the TUI and their bundles reach none of it; the Health terminal screen draws its plugin's scene at 80x24 and 120x40. missing: per-plugin sandbox pages, and phone scene captures that frame the island instead of the list above it.
22. ✓ Land and CI reject unexplained increases to bundle budgets and quality caps. missing: none.
23. ✓ Lint caps wall-clock calls and fixed sleeps in tests. missing: removing the existing findings.
24. ✓ CLI evidence writers reject leftover dates, UUIDs and absolute home or temporary paths before saving. missing: none.
25. ✓ Landing verifies a fresh checkout and refuses to fold generator changes outside owned paths. missing: none.
30. ◐ A check or a test that passed for exactly these inputs is not run again, on this machine or on another: a content-addressed result cache signs every pass with the machine that earned it, serves it from an R2 Worker or from the fleet coordinator over Turborepo's `/v8/artifacts` API, and a gate accepts only the keys committed to `trusted-keys.json`. missing: `tooling/land` and the integration queue consulting the cache before each gate, CI signing with its own key, and each machine's key enrolled.
26. ○ Destructive Git commands cannot change an agent's colocated worktree. missing: a guard before Git mutates the index or files; a Git ref hook was tried and rejected, because it aborts after `reset` has already changed tracked files and the index, so it cannot protect a worktree and stays uninstalled (recorded in [31](plans/31-deferred.md)).
27. ◐ The web UI is a plugin written in Foldkit while it migrates to Effect UI one view at a time, an Effect UI view inside a Foldkit page being an island. Eleven views are islands (Usage, Plugins, Budgets, Traces, Config, the plugin manager, the Backlog board, the first-run card, Settings › Members, Activity, Access requests), each landed with its own tests, screenshots and a bundle budget that stood; the entry chunk shrank at each step, the page body of an island shrinks to a few hundred bytes and the component behind it loads lazily, and a page-covering island draws nothing before its first read so it cannot eat a neighbour's clicks. missing: the thread panel, timeline, composer, palette and thread list are next, then the shell root with Foldkit removed and the budgets lowered.
28. ◐ Model work is measured where it costs least and before it is trusted. Cache behaviour was read from a provider that reports cached tokens per request (a fixed ~24 k prefix, 99 % cached on a warm thread, 83 % in a warm child, cache dying in about 45 minutes, and two simultaneous cold starts both missing). missing: the same measurement is owed on the cheapest configured model through maocode's own `usage` counters, the child-run index is not yet brought up to the parent's cache, and a child start is staggered only in the plan.
29. ✓ The continuous integration that runs every gate on a push lives in the repository and runs the static checks first, then the unit, system and acceptance suites side by side, each suite its own job on one selected runner: the `CI_RUNNER` repository variable picks Blacksmith or another label and falls back to `ubuntu-latest`, and `deploy/ci-runner/install.sh` installs the official runner in a disposable Ubuntu 24.04 guest for the self-hosted fallback. A documentation-only change runs the static checks and no test job; a code push runs the affected unit tests only (a lockfile, dependency or test-config change runs all of them); the system, acceptance and Secret Service suites run when what they cover changed, nightly, with `[full-ci]` in the tip commit message, or on a manual dispatch; a newer push supersedes an older run. missing: GitHub Actions' free minutes were the reason to move (a full run is about 30 Linux minutes), Blacksmith is configured but not measured, and the runner cost is not reduced past these selection rules.
31. ✓ Opening a long thread reads its newest page and asks for the one before it only when someone scrolls back, so the first open costs the same whatever the history behind it, and the CLI, the web and the transport read one stream encoding. missing: the TUI's own thread view still opens on the whole thread.
33. ◐ A thread's row commands reach every channel: the TUI renames, archives and restores the sidebar row under the cursor through typed commands (`tui.thread.rename` / `.archive` / `.restore`, keys `r` / `a` / `u`) that seed the operation's `thread` field from the row, and lists the archived rows through `threads.list { includeArchived: true }` behind a `v` filter so restore is reachable at all. missing: the web half (the thread list's own row commands and an archived filter), and purge stays a palette row on both UIs.
32. ✓ An idle process waiting on another process's events pays one index lookup per wake-up, not a table read: the `sqlite` event bus notices an append from the newest offset, backs off to twice a second in silence, wakes a subscriber within 25 ms, and keeps the old timer-poll path switchable per installation. missing: none.
34. ✓ An installation can repoint its own shorthand letters: `cli.shortcuts` in `<home>/config.json` maps a letter (`s`) or a group-scoped key (`threads.l`) to any command word, laid over the letters the build declares, read before anything parses so no boot pays for it, and a key that cannot be applied is said out loud with the spelling that would work instead of being thrown. missing: a letter cannot be removed, only repointed (the parser owns the declared one), and the table has no project layer.
35. ✓ A feature map two stacks both edited is regenerated, never merged by hand: `node --run map --fix` writes every row's operations cell from the operation registry, keeps one row per feature when a jj or a git conflict left two, and stages a TODO row for a namespace nobody mapped; `map --check` still fails on the cells only a person can write. missing: the sorted review pins (the exposure groups and the no-node-imports lists) are still hand-ordered.
