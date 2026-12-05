# catch-up (proof of concept, off by default)

Open a thread where you stopped reading, not at its end, and see in one row what happened since. Borrowed from
Discord's new-messages line and "Jump to present" bar, Zulip's landing on the first unread message, and Slack Catch
Up's one-line summary.

Turn it on: `mao plugins enable catch-up` (or Settings → Plugins).

## What it adds

1. `catchUp.recap { threadId, after? }` (query; agent tool, MCP tool, `mao catch-up recap <thread>`, palette): turns,
   tool calls, edited files, how the newest turn ended (`done`, `failed`, `needs-you`, `running`) and the first line of
   the last answer, after the caller's place (`threads.seen`) or `after`. Counted from the messages, no model.
2. A `thread.body` island after the timeline (`@maocode/catch-up/ui/bar`): when a thread opens on its "Since you left"
   line (the thread view lands there itself, plugin or not), a row sticks to the pane's foot with the recap, **New** (J) back to the line, **Jump to
   latest** while you read above the end, and × to hide it. It reads the recap again when new messages arrive while the
   window is visible and focused.

## How it plugs in

The reader's place is the threads plugin's (`threads.seen` / `threads.see`); the "Since you left" line is the timeline's
own, carries the place it marks (`data-seq`), and the thread view opens on it (`apps/web/test/since-line.system.test.ts`). This plugin adds no table. Each panel's island watches only its own
pane, so two panels on one thread keep their own scroll.

Proof: `test/fold.test.ts` (the recap fold) and `apps/web/test/catch-up.system.test.ts` (three unseen turns, landing,
Jump to latest, J), screenshots in `apps/web/artifacts/poc-2026-12-05/catch-up/`. Write-up:
`docs/research/poc-catch-up.md`.
