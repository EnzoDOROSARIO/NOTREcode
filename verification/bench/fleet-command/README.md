# Fleet command: one unit file on the hosts, against the same file here

The owner wants a fleet run to feel like a local one: first output under 1 s, and the verdict within 1 s of a local run.
This bench measures both on the real hosts, and what the shared ssh connection saves per call.

```sh
node verification/bench/fleet-command/run.ts [--file <unit test>] [--runs 3] [--seconds 60] [--local]
```

| series         | what it runs                                                                     |
| -------------- | -------------------------------------------------------------------------------- |
| `connect-new`  | `ssh <host> true` on a connection of its own, per host                           |
| `connect-kept` | the same on the connection the queue's client keeps for ten idle minutes         |
| `fleet`        | `test:remote -- run unit --fresh <file>`, with the phases the client reports     |
| `local`        | the same file in Vitest here, only with `--local`, because it loads this machine |

No new sample starts after `--seconds`; one that has started ends first, so run this while the hosts' queues are short. A sample that did not exit 0 is printed and left out of the medians. For a number from before
this change, run the bench's `fleet` command from a checkout of main at `28440b9846f4`.

## Numbers

Median of 5 on 2026-12-24, from the M4 at load about 21:

| host    | `connect-new` | `connect-kept` |
| ------- | ------------- | -------------- |
| cachyos | 348 ms        | 120 ms         |
| emi     | 389 ms        | 120 ms         |
| m1      | 470 ms        | 143 ms         |

The `fleet` and `local` series have no numbers yet: on 2026-12-24 the hosts' queues held some 90 runs each, and a sample would have timed those. The numbers from before the change come from the run records the hosts kept, not from this bench: see
[verification-speed.md, section 6](../../../plans/work/verification-speed.md#6-outside-the-gates-clock).
