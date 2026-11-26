# @maocode/advisor

Ask a second model for a review or an opinion on the current step of a thread: `advisor.ask` reads a bounded excerpt of the thread, sends it with the question to a model, and answers in text. It is one operation on every channel, and the model call goes through `models.invoke`, so usage, budgets, fallbacks and accounts all apply unchanged.

**Off by default.** Every answer spends tokens on a second model, so the installation opts in by enabling the built-in with a model ([AGENTS.md](../../AGENTS.md) "Writing plugins" 1).

## What it provides

| Entry                        | Exports                                              |
| ---------------------------- | ---------------------------------------------------- |
| `@maocode/advisor`           | `advisorPlugin(options?)` (setup needs nothing else) |
| `@maocode/advisor/contracts` | `advisorAsk`, `AdvisorNotConfigured`, `operations`   |

| Operation     | Kind     | What                                                                                                                                                                                                      |
| ------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `advisor.ask` | mutation | `{ threadId, question (1–4000 chars), model? }` → `{ advice, model, inputTokens, outputTokens, costMicros, excerptMessages }`. `model` defaults to `plugins.builtin.advisor.config.model`. Spends tokens. |

Every channel from the one exposure ([src/exposures.ts](src/exposures.ts)): an agent tool, an MCP tool, `mao advisor ask <thread> <question> [--model <id>]` and the web palette. The thread id defaults from `MAO_THREAD_ID` inside a thread's turn, so an agent asks about the thread it works in. Errors keep their own tags: `AdvisorNotConfigured` (no model set), `ModelError` (what the provider said, with its retry hint), and the threads `ReadError` (`ThreadNotFound` for an unknown thread).

## Design

1. **The excerpt is bounded, newest first.** The operation reads `messages.list { thread, order: 'desc' }` **as the caller** (no `withInvocation`), so the members guard on that read applies to whoever asked: a participant who cannot read the thread cannot ask an advisor about it. It walks newest → oldest, renders each message as `author: text`, summarizes tool results to `[tool <name>]` (the name comes from the `ToolCall` part of the same window) and stops at the first message that would not fit `maxExcerptChars`. The advisor always sees the step under review.
2. **One model call, through the kernel.** `models.invoke` streams the answer: the system prompt is a fixed reviewer prompt, the user turn is the excerpt, then `---` and the question. `Stream.runCollect` joins the text deltas and reads the `Finish` for the model that answered (after a fallback it can differ), the token usage and the cost. Budgets guard `models.invoke`, so a denied budget fails the ask before the provider runs, with the budget's own `OperationDenied`.
3. **No swallowing.** A missing `Finish` is a contract violation and a defect; a provider failure keeps its `ModelError` tag and hint; a missing thread stays `ThreadNotFound`. Nothing is remapped to a generic failure.
4. **Traceable.** One span, `advisor ask`, with `model.id` and `excerpt.messages`.

## Who may call it

Anyone with `steer` on the thread: its members, its owner, an installation admin. Never a viewer or a non-member, and an agent acting for a viewer has the viewer's rights ([`@maocode/members`](../members/README.md), `plugins/members/src/policy.ts`). It is in no exposure group (`@default`, `@ui`, `@admin` never resolve it): a paired device or a default client token cannot reach it, while `@tools` resolves it for a UI token. It spends money in the thread's name, like `agent.run`.

## Configuration

`plugins.builtin.advisor.config` (built-in entry [`packages/runtime/src/advisor-builtin.ts`](../../packages/runtime/src/advisor-builtin.ts), **off by default**):

| Field             | Default | What                                                                    |
| ----------------- | ------- | ----------------------------------------------------------------------- |
| `model`           | —       | The model to call, e.g. `anthropic/claude-opus-4-5` (`mao models list`) |
| `maxExcerptChars` | 24000   | Character budget of the thread excerpt (1000–200000)                    |
| `maxOutputTokens` | 2000    | Output tokens one answer may spend (1–32000)                            |

```bash
mao plugins enable advisor
mao config set plugins.builtin.advisor.config.model anthropic/claude-opus-4-5
```

## Tests

`pnpm exec vitest run plugins/advisor/test`: the answer and its usage, the excerpt budget (newest kept, oldest dropped, tool results summarized), `AdvisorNotConfigured` without a provider call, `ThreadNotFound` unchanged, a budget denial before the provider runs, and the single tool exposure with its CLI spelling. `packages/runtime/test/advisor-builtin.test.ts` proves the built-in is off in a default profile and exposes `advisor.ask` once enabled.

## Open

1. The excerpt is text and tool names only: attachments and tool outputs are not replayed, the advisor can ask a tool of its own if it needs the file (it has no tools today).
2. The advisor has no memory of earlier answers; ask again with a new question instead.
