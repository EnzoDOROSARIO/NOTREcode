# timestamps

The time of every row in a thread's timeline: each person's message and each answer (beside Copy), each tool call (at
the row's end, after its duration) and each turn on the scroll rail's card. Quiet and muted, the full date in the
tooltip, as DSH draws it.

## Settings

`plugins.builtin.timestamps.config.show` (per installation; `mao config set` or Settings → Plugins):

| Value      | Reads                                                |
| ---------- | ---------------------------------------------------- |
| `absolute` | `21:40`, `Yesterday 21:40`, `Dec 1, 21:40` (default) |
| `relative` | `now`, `5m ago`, `3h ago`, `Yesterday`, `Dec 1`      |
| `off`      | nothing: the plugin contributes no UI                |

## How it plugs in

The timeline does not know this plugin. It draws three slots and hands each item the row's time as `{ at }` (ms since
the epoch; `0` while a call still streams, which draws nothing):

1. `timeline.message.meta` — beside a message's Copy, `{ threadId, messageId, at }`.
2. `timeline.tool.meta` — at a tool row's end, `{ threadId, callId, at }`; this item sits after the agent loop's tool
   timing (`turn-summary.tool-meta`), which says how long the call took.
3. `timeline.rail.meta` — on the turn rail's card, beside the turn's kind, `{ threadId, at }`.

One Effect UI island per style (`./ui/absolute`, `./ui/relative`), so the page loads only the configured one. It adds no
operation and no table. Proof: `test/timestamps.test.ts` and `apps/web/test/timeline-long.system.test.ts`, screenshots
in `apps/web/artifacts/timeline/`.
