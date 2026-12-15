# When the rail's count pills appear

```sh
node verification/bench/web-badges/badges.ts '<page url>?view=notrecode-update' [runs=5]
```

Drives an already running page (a scratch instance from `node verification/src/scratch/main.ts up`) in Chromium at
1280 × 800. Each run is a fresh browser profile's first visit, then its reload with the profile's storage kept, as a
person reopening the tab. `?view=notrecode-update` opens Update NOTREcode, whose tab wears the checkout's `behind` count.
One JSON line; no timing assertion.

| field              | what it is                                                                |
| ------------------ | ------------------------------------------------------------------------- |
| `fcpMs`            | navigation start → first contentful paint                                 |
| `railMs`           | → the first frame with the dock's rail in the DOM                         |
| `badgeMs`          | → the first frame with a count pill (`data-wb-badge`, `data-badge`) in it |
| `badgeAfterRailMs` | how long the pill lags the rail                                           |
| `shift`            | the layout-shift score recorded over the visit: a pill that pushes a row  |

## Measured 2026-12-07 (owner r70 #3)

Apple M4, macOS, the Vite dev entry of a scratch instance, load average 33–40, five runs, medians in ms.

| visit    | build                    | fcp  | rail | pill | pill after rail | shift |
| -------- | ------------------------ | ---- | ---- | ---- | --------------- | ----- |
| first    | before                   | 1220 | 1333 | 2611 | 1278            | 0.001 |
| reopened | before                   | 240  | 307  | 1815 | 1483            | 0.001 |
| first    | after (last counts kept) | 892  | 980  | 3115 | 2081            | 0.001 |
| reopened | after (last counts kept) | 336  | 403  | 403  | 0               | 0.001 |

A reopened page draws its pills with the rail, from the counts this device last saw; the live answers replace them.
A first visit has nothing kept and still waits for the plugins' kinds and their queries.
