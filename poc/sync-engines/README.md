# poc/sync-engines: our sync next to Syncular and TanStack DB

Asks whether an engine from localfirst.fm should replace ours, on the cases we care about. The candidates and the
provisional answer are in [research/sync-engine-compare-2026-12-23.md](../../research/sync-engine-compare-2026-12-23.md).

**Result: on the wire Syncular and ours cost about the same. Syncular adds an offline edit that is sent later, and 535 kB
gzipped to the page.** Run once on the fleet host `emi` (WSL, shared with other jobs), 2026-12-24.

## Run

```sh
node poc/sync-engines/bench.ts 2000 5     # bytes and time per case, one JSON line each
node poc/sync-engines/bench/size.ts       # what each client library adds to a page
```

## Bytes and time per case

2000 messages, five rounds. Bytes count both directions, handshake included; times are medians.

| Case                        | Ours, bytes | Ours, deflated | Ours, ms | Syncular, bytes | Syncular, deflated | Syncular, ms |
| --------------------------- | ----------: | -------------: | -------: | --------------: | -----------------: | -----------: |
| Open the newest page        |     433,831 |          5,489 |     24.2 |         439,921 |              6,651 |           95 |
| Reload, nothing new         |         735 |            548 |     12.3 |             366 |                335 |         17.2 |
| Reload, no stored page      |     433,831 |          5,489 |     17.2 |               – |                  – |            – |
| Reconnect after 3 messages  |      13,727 |            907 |      9.5 |          14,129 |              1,195 |         42.1 |
| Second tab                  |         735 |            549 |      8.4 |         not run |            not run |      not run |
| Offline edit, restart, send |     refused |        refused |  refused |           1,107 |                896 |          137 |

TanStack DB takes 1.4 ms to put the same 100 messages in its store. Its bytes are ours, because the wire stays ours.

The offline edit reached a second device through the server in every round.

## Size in the page

`size.ts` on the fleet host `cachyos`, 2026-12-24: one minified module per entry.

| Entry                                     |         Bytes |     Gzipped |
| ----------------------------------------- | ------------: | ----------: |
| Our client with conditional reads         |       218,583 |      70,460 |
| TanStack DB, collections and live queries |       221,327 |      67,645 |
| Syncular, page side                       |        32,760 |      10,398 |
| Syncular, worker side                     |       401,228 |     123,320 |
| Syncular, `sqlite3.wasm`                  |       864,752 |     401,052 |
| **Syncular, all three**                   | **1,298,740** | **534,770** |

Our entry contains the parts of Effect it uses, which the page ships anyway, so it overstates what our sync adds.
TanStack DB and Syncular would come on top of our client, not in its place, for everything that is not a synced row.

## Cases

One thread of 2000 messages, each with a 3.7 kB tool result. A view opens on the newest 100.

| Case                       | Ours                           | Syncular                             | TanStack DB             |
| -------------------------- | ------------------------------ | ------------------------------------ | ----------------------- |
| Open the newest page       | `messages.watch` with `tail`   | A scope that holds that page         | Fills its store with it |
| Reload, nothing new        | Resumes from the stored cursor | Reopens its database, one sync round | Bytes are ours          |
| Reconnect after 3 messages | Resumes from the cursor        | One sync round                       | Bytes are ours          |
| Second tab                 | A connection of its own        | Not run: tabs need a browser         | Bytes are ours          |
| Offline edit               | Refused by decision            | Edit, restart, send, read elsewhere  | Not run                 |

## Limits

- The messages repeat themselves, so the deflated sizes are far smaller than real threads give. Use them to compare the
  two engines, not to predict traffic.
- "Reload" and "second tab" assume the page kept the messages and their cursor. They measure what our protocol can do,
  not what the web page does today; the recorded page sessions in the research note cover the page.
- Our side uses the real contracts and transport over a small in-memory implementation, not the threads plugin. It
  leaves out the plugin's storage, its guards and the page's own stores.
- Syncular's transport is a function call, ours a loopback socket. Compare bytes between engines, never times.
- Each frame is deflated alone. A real socket keeps its dictionary between frames, so real traffic is smaller.
- There is no browser: Syncular's worker, its OPFS storage and its tab leadership are not exercised.
