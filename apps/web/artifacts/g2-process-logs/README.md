# Process log reads: captures

`processes.logs` is read by the pane the Processes panel opens, once when a row's Logs is pressed and then by the
`logs` Subscription every 2 seconds while the pane stays open. A read can fail on its own — the record is gone, the
supervisor stopped answering, the log file is not readable — and that failure used to arrive as the panel's `Failed`
message: the same outcome a refused Stop or Restart produces. So a refused log refresh replaced the panel's alert with
the read's reason, cleared `busy` under a mutation that was still running, and made the pane render its empty tail as
"No output yet." — a claim about the process, made from a read that never happened.

`LogsRefused { name, message }` is that read's own outcome (`plugins/processes/src/ui/processes.ts`). It carries the
process it belongs to, so a poll that answers for another pane or after the pane closed moves nothing; it keeps the
last good tail and states its reason above it; it never touches `busy`, which only a mutation and the list read own; and
`No output yet.` now needs a _successful_ read (`logsRead`) as well as an empty tail.

Proven by `apps/web/test/process-logs-read-state.effect.test.ts`; these four cells are the same state on the real app.

One scratch instance, four cells, one fixture per cell: a process started through `processes.start` with a fixed
command (`printf "VITE v8 ready in 240 ms\n"; sleep 600`, so no live output of anything is captured), its Logs pane
opened once so the tail is a real read, then its log file made write-only (`chmod 200`, the supervisor still appends,
every reader is refused) so the next poll is genuinely refused by `processes.logs`.

| File                            | Viewport | Scheme | Theme     | Fixture                 | Actions                                                                         | Settled on                     |
| ------------------------------- | -------- | ------ | --------- | ----------------------- | ------------------------------------------------------------------------------- | ------------------------------ |
| `g27-refused-light-desktop.png` | 1280×800 | light  | `default` | `fixture-light-desktop` | palette `Open Processes`, that row's `Logs`, `chmod 200`                        | `[data-logs-error]` on the row |
| `g27-refused-light-phone.png`   | 390×844  | light  | `default` | `fixture-light-phone`   | the same                                                                        | the same                       |
| `g27-refused-dark-desktop.png`  | 1280×800 | dark   | `default` | `fixture-dark-desktop`  | the same, after `notre config set web.theme '{"mode":"dark","name":"default"}'` | the same                       |
| `g27-refused-dark-phone.png`    | 390×844  | dark   | `default` | `fixture-dark-phone`    | the same                                                                        | the same                       |

Read from each page in the same instance, before the shutter:

| Cell          | Tail (`[data-logs]`)      | Refusal (`[data-logs-error]`, `role=alert`)                                                                     | `#processes-error` | Page overflow |
| ------------- | ------------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------ | ------------- |
| light desktop | `VITE v8 ready in 240 ms` | `Could not read the output of fixture-light-desktop. ProcessControlFailure: could not read … PermissionDenied…` | empty              | 0 px          |
| light phone   | `VITE v8 ready in 240 ms` | `… of fixture-light-phone. …`                                                                                   | empty              | 0 px          |
| dark desktop  | `VITE v8 ready in 240 ms` | `… of fixture-dark-desktop. …`                                                                                  | empty              | 0 px          |
| dark phone    | `VITE v8 ready in 240 ms` | `… of fixture-dark-phone. …`                                                                                    | empty              | 0 px          |

Shot on `node verification/src/scratch/main.ts up` (scripted model, no tokens, no provider key, `HOME` inside the
scratch dir) on macOS, source at commit `8283aba7` plus this change, evidence dir
`/tmp/g27-evidence` (the instance was removed with `down`; `0 processes name it`). One `up` … one `down` covered all
four cells; `web.theme` was written between the pairs and reset to `{"mode":"system","name":"default"}` before `down`.

## How these were shot, and what they cannot show

1. `shot` waits for one `--expect` text and shoots; it runs no command between opening a pane and the shutter, and the
   state here needs a log file made unreadable in between. So the four cells came from a one-off Playwright driver on
   the same instance (`G27_WEB_URL` from `up`), not from `shot`; it is not in the repo because it is one fixture loop
   over four cells, not a surface of the product.
2. A refusal a _person_ is likely to see is a different one: `processes.shutdown` and a supervisor respawn both leave
   `processes.logs` answering, so the fixture uses an unreadable log instead of an unreachable record. The refusal
   text is the operation's own — `ProcessControlFailure` with the log path, the `PermissionDenied` cause and the
   server's hint — and the scratch home's absolute path is in it, which is why the rows above elide it.
3. The **restart stays busy** half of the invariant is `apps/web/test/process-logs-read-state.effect.test.ts` only: in
   an earlier pass this instance ran the same fixture with a `trap '' TERM` process and a Restart pressed before the
   log was made unreadable, and the restart had already resolved when the refusal landed (`aria-busy` read `false`), so
   a capture of that pair would prove nothing. The four committed cells therefore record `aria-busy="false"`.
4. Phone cells are Chromium emulation at 390×844; no physical device was used. Keyboard focus, a screen reader and the
   software keyboard over the pane are untested here.
