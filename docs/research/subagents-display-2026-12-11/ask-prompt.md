Answer from knowledge only; do not run commands or edit files.

# A product need: seeing and following the helper agents a coding agent starts

A developer works with an AI coding agent in a chat-like thread (desktop web app, also used on a phone at 390 px wide). One request from the developer becomes one "turn" of the agent. During a turn the agent often starts helper agents ("subagents"): sometimes several in parallel, sometimes in the background so the main agent answers first and the helper keeps working for minutes after. Helpers come from two kinds of engines: some run as full threads of their own (they have a complete transcript, can be opened, stopped and retried), others run inside an external CLI agent (like Claude Code's Task/Agent tool) where the app only receives a stream of the helper's events: its start, each tool call it makes and that call's answer, its own text, and finally its result or failure.

What the developer wants, in their words:

1. "I can't see my subagents at all: which ones are still going, which finished, which failed."
2. While one runs: what it is doing right now (its current step, e.g. "Running tests" / "Reading src/app.ts"), and how long it has been going.
3. Open one to read what it did (its transcript) and follow it live while it works; then get back to the main thread without losing my place.
4. When one finishes (including a background one that finishes long after the main agent answered): its result, without hunting for it.
5. Act on one: stop it, retry a failed one, and ideally send it a message (steer it) while it runs.
6. Not lose track when the turn that started them has scrolled far up, or when I come back after a break.

Constraints: works on desktop (1280 px, a main column about 600 px wide plus optional side columns) and on a phone (390 px, 44 px touch targets); keyboard reachable; quiet, dense developer-tool look (small radii, thin borders), no decoration; several threads can run at once; stopping or sending must stay an explicit human action. Some helpers have no transcript of their own, only the event stream, so the design must work for both kinds.

Questions:

1. Which 2–4 products solve this (or something close enough to adapt) with the best UX? Think of coding-agent apps (Claude Code desktop and its terminal UI, Claude.ai, Cursor background agents, Codex, t3code, OpenCode, GitHub Copilot agent, Devin, Linear agents) and anything outside coding that shows parallel background jobs well (CI job lists, download managers, Slack threads). Say where each puts the helpers: inline in the transcript under the step that started them, a side panel, a floating card or dock above the input, a tab, a separate page. Mark what you have actually seen versus inferred.
2. What exactly to copy from each, and what to skip, with reasons.
3. The usual way to make this good, step by step (states, density, what one row shows, what opening one does, how "follow live" works, how a finished background one announces its result, phone layout).
4. One idea we would not think of.

Keep it under 900 words, numbered lists.
