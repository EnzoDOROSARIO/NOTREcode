# Landing queue: the four read states

The Landing queue panel (`plugins/integration-queue/src/ui/queue.ts`) starts its one read — `integrations.list` — from
`init`, so the very first paint happens before the kernel has answered. Three of the states it can then be in have no
entries, and saying which fact it is takes a field of its own: `loaded` records that a read answered at least once, and
only `Loaded` sets it. `init` sets `busy: true, loaded: false`.

| State              | What the panel knows                         | Model                                        | Entries slot                                                    |
| ------------------ | -------------------------------------------- | -------------------------------------------- | --------------------------------------------------------------- |
| Reading            | nothing yet                                  | `busy: true`, `loaded: false`, `error: ''`   | `#queue-reading`, `role="status"`: "Reading the landing queue…" |
| Empty queue        | `integrations.list` answered, nothing queued | `busy: false`, `loaded: true`, `entries: []` | `#queue-empty`: the one recovery command                        |
| Refused first read | the read failed and nothing ever answered    | `busy: false`, `loaded: false`, `error: '…'` | nothing: `#queue-error` carries `role="alert"`                  |
| Refused refresh    | rows from an earlier read, then a failure    | `busy: false`, `loaded: true`, `error: '…'`  | the rows: `Failed` never clears `entries`                       |

`aria-busy` on `#queue-panel` follows `busy`, so the panel is announced as busy for the whole first read rather than
looking settled and empty.

Refresh (`[data-queue-refresh]`) is the retry: there is no second button for it. A requeue has its own semantics — an
entry goes back in line only when its base moved, bounded by `attempts` — so a Retry next to a quoted error would
promise a write the panel does not have.

The intro paragraph that sat above the error line ("Landing, one entry at a time per target: …") is gone: it repeated
the empty state's command on every state, including the one where a person is reading rows that already exist. The
empty state keeps that command and adds the rest.

Proof: `plugins/integration-queue/test/h3-landing-queue-read.effect.test.ts` drives the panel through `HtmlScene` on
`QueueNoDeps` — the reading state before a resolve, the empty state after `Loaded([])`, a refused refresh that keeps a
row and alerts, and the absence of the intro paragraph. The populated, grouped, cancel and watch scenes stay in
`plugins/integration-queue/test/ui.effect.test.ts`; the real app stays covered by
`apps/web/test/queue-panel.system.test.ts`, which opens the panel from the palette and follows a real enqueue to
`landed`.

Gap: the reading state has no capture — the panel is already populated by the time a browser test can screenshot it, so
a frame of `#queue-reading` needs a scratch instance whose `integrations.list` is slow or held.
