# Clients and Landing queue, after the products that solved them (2026-12-05)

Owner round 29: the Clients panel's History listed every one-call socket a browser left behind (r29-img6), and the
Landing queue showed one box per target with "thread 6d23cd3a · landed" (r29-img7). Both rebuilt with `replicate-best`;
the needs were sent to the NOTREcode lead neutrally (`ask-opinion`, correlation `r29-clients-landing`). Everything below
is _(recall)_ of the products' current screens unless a URL is given: no reference was opened live in this pass.

## Clients — connected devices

References: [GitHub Settings › Sessions](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/viewing-and-managing-your-sessions)
(one row per browser/device, "This device", last active, Revoke), Google Account "Your devices" (device-type name parsed
from the platform, "Chrome on Mac", sessions folded per device), [Tailscale Machines](https://tailscale.com/kb/1372/machines)
(one row per machine, a connected dot, last seen, the address as the quiet line), Figma/Google Docs presence (what each
person is on now).

| Element             | Best                                   | Before                   | Verdict                                                               |
| ------------------- | -------------------------------------- | ------------------------ | --------------------------------------------------------------------- |
| Unit of a row       | GitHub, Google: a device               | one row per socket       | copy: participant + client + platform + host/address is a device      |
| Live vs past        | Tailscale: dot + last seen in one list | Live / History tabs      | copy: one list, "Connected now" then "Seen before"                    |
| Name                | Google: "Chrome on Mac"                | "NOTREcode web as local" | copy: client on host, else on platform (platform now kept in history) |
| Current device      | GitHub "This device"                   | "this session" text      | copy: "This browser" badge, sorted first                              |
| What it does        | Figma presence                         | operation ids            | adapt: thread titles, running a turn / watching (as the chip)         |
| Past sessions       | Google folds them                      | each listed              | copy: a count with a disclosure, 50 shown                             |
| Odd address         | Tailscale highlights                   | none                     | lead's idea: warning colour outside loopback/private/tailnet          |
| Disconnect / Revoke | GitHub Revoke                          | none                     | skip now: no operation exists; gap                                    |
| New device flag     | Google security alert                  | inbox item exists        | keep the inbox item; no rail badge yet                                |

Lead (2026-12-05): yes to device grouping, live first with no tabs, "this browser", folding; skip avatars here; Disconnect
and Revoke are two actions, Revoke an alert dialog — both left as gaps (no operation).

## Landing queue — merge queue

References: [GitHub merge queue](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue)
(position, the reason an entry left the queue), Mergify's queue dashboard (what an entry waits on), Graphite's merge
queue (one landing's steps), Bors (batches; skipped).

| Element         | Best                             | Before                     | Verdict                                                                    |
| --------------- | -------------------------------- | -------------------------- | -------------------------------------------------------------------------- |
| Layout          | GitHub, Mergify: sections        | one box per target         | copy: Landing now / Waiting / Needs attention / Done                       |
| Entry name      | all: the PR title                | `thread 6d23cd3a`          | copy: the thread's title (`threads.get`), short id when unreadable         |
| Target          | GitHub: base branch chip         | full `path#branch` heading | copy: `project › branch` chip, full target in the tip                      |
| Steps           | Graphite                         | none                       | copy: Rebase → Checks → Land with each done step's time                    |
| Waiting on      | Mergify                          | none                       | copy: `#n` and "behind <title>" / "next"                                   |
| Failure         | GitHub: one line why             | note                       | keep: the gate's phrase and its first line, in danger ink                  |
| History         | GitHub: removed entries in a log | mixed in                   | copy: Done folded behind its count, per instance                           |
| Retry / reorder | Mergify, GitHub                  | none                       | skip: no requeue or reorder operation; requeue has its own semantics (gap) |

Lead: yes to sections, title, chip, steps; also wants per-step elapsed (done steps only: the contract records a phase's
time when it ends), keyboard reorder and Retry (no operation: gap), and parked rows naming the one action that unparks
them (the note carries it when the queue wrote one).
