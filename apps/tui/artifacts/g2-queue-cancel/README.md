# Cancel on a settled Landing queue entry (`GG18`)

The `/queue` screen's `t` on an entry that already settled, and the same key on one still in line.

`apps/tui/test/queue-settled-cancel.test.ts` opens the screen over a fixture with two entries on one target: one landed,
one queued. Pressing `t` twice on the landed row sends no `integrations.cancel` at all — the screen answers with the state
the entry settled in and the command that queues its thread again
(`already landed: notre integrations enqueue <thread> queues it again`), because there is nothing left to call off. Pressing
`t` on the queued row still asks first and cancels second, and the call names exactly that entry's id.

`integrations.cancel` keeps its own guard: a row can settle between the two presses, so the screen's answer is the first
one and never the only one.

- `queue-settled-cancel-refused-80x24` — the landed row's refusal, one line under the rows.
- `queue-settled-cancel-wide-120x40` — the same refusal at the wider terminal.
- `queue-queued-cancel-armed-80x24` — the queued row after one press: `press t again to run it · any other key cancels`.
- `queue-queued-cancelled-80x24` — the queued row's answer, naming the entry and its thread.
