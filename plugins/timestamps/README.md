# timestamps

The time of every message in a thread's timeline: each person's message and each answer (beside Copy) and each turn on
the scroll rail's card. A tool row shows only its duration (owner round 52, DSH's one-line ToolRow): its message has
the time. Quiet and muted, the full date in the
tooltip, as DSH draws it.

## Settings

`plugins.builtin.timestamps.config.show` (per installation; `notre config set` or Settings → Plugins):

| Value      | Reads                                                |
| ---------- | ---------------------------------------------------- |
| `absolute` | `21:40`, `Yesterday 21:40`, `Dec 1, 21:40` (default) |
| `relative` | `now`, `5m ago`, `3h ago`, `Yesterday`, `Dec 1`      |
| `off`      | nothing: the plugin contributes no UI                |

## How it plugs in

The timeline does not know this plugin. It draws two slots and hands each item the row's time as `{ at }` (ms since
the epoch; `0` while a call still streams, which draws nothing):

1. `timeline.message.meta` — beside a message's Copy, `{ threadId, messageId, at }`.
2. `timeline.rail.meta` — on the turn rail's card, beside the turn's kind, `{ threadId, at }`.

One Effect UI island per style (`./ui/absolute`, `./ui/relative`), so the page loads only the configured one. It adds no
operation and no table. Proof: `test/timestamps.test.ts` and `plugins/timestamps/test/timeline-long.system.test.ts`, screenshots
in `apps/web/artifacts/timeline/`.
