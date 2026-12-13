# The web page on a 5 000-message thread

```sh
node verification/bench/web-open/open.ts [messages=5000] [scrolls=200]
```

Seeds a scratch home in `/tmp` over the SDK with one thread of `messages` messages (every third an agent step with a
paragraph, a tool call and its result; the rest one-line messages), starts the real `apps/web/src/dev.ts` entry on that
home and drives Chromium through the page's own `#select-<threadId>` row with Playwright. One JSON line; no timing
assertion. It measures the page, the timeline and the thread panel; it does not edit them (`p2-perf-web-tui`).

| field                          | what it is                                                                                                   |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| `seedMs`                       | the SDK writing the thread, before the server starts                                                         |
| `firstRenderMs` (page)         | navigation start → the first frame with both `#messages` and `#composer` in the DOM                          |
| `firstRenderWallMs` (Node)     | the same, seen from outside the page                                                                         |
| `openMs`                       | the click → the thread's rows are in the DOM                                                                 |
| `openPaintedMs`                | → the first painted frame after that                                                                         |
| `domRows`                      | children `#messages` holds: the window the view keeps, not the history                                       |
| `heapBeforeMb` / `heapAfterMb` | `performance.memory.usedJSHeapSize` before and after `scrolls/2` wheel-ups and wheel-downs over the timeline |
| `deriveMs`                     | in this process: `timelineItems` over the same thread — the rows the thread view derives, once per render    |
| `windowMs`                     | `windowItems` over those rows, the slice after the derivation                                                |

## Measured 2026-11-29

builder-wsl: AMD Ryzen 7 3800X, WSL2, Node 24.22.3, one run each, load average 22.

| messages | `deriveMs` | seed  | first render (dev entry) | open (DOM) | open (painted) | `domRows` | heap before → after the scrolls |
| -------- | ---------- | ----- | ------------------------ | ---------- | -------------- | --------- | ------------------------------- |
| 100      | —          | 1.7 s | 16.4 s                   | 891 ms     | 954 ms         | 81        | 82.4 → 82.4 MB (20)             |
| 500      | 0.5        | 6.5 s | 8.9 s                    | 286 ms     | 325 ms         | 81        | 87.5 → 87.5 MB (100)            |
| 5 000    | 7.1-7.3    | 18 s  | 7.3-10.8 s               | 221-547 ms | 266-624 ms     | 81        | 82.4-92.9 → the same (200)      |

What these numbers say, and one thing they do not:

- The timeline draws 81 rows for a 5 000-message thread: the view windows (`timeline.ts` `windowItems`), and opening the
  thread costs 0.55 s, not the seconds the payload used to take (`verification/bench/thread-open`).
- Scrolling the whole timeline twice leaves the JS heap flat, so a scrolled row is not retained.
- The first open at 100 messages (891 ms) is slower than at 5 000 (547 ms): the first open loads and compiles the thread
  panel's chunk. It is a first-load cost, not a history cost.
- `timelineItems` costs 7.1-7.3 ms at 5 000 messages and 0.5 ms at 500, and `windowItems` costs nothing: the slice is
  cheap, the derivation is not, and the thread view now reuses cached rows for the timeline, earlier count and approval lookup. That is the web's copy of what
  [the TUI's frame bench](../tui-frame/README.md) measured and fixed.
- `firstRenderMs` is the **dev** entry, so it includes Vite compiling the dependency graph on first request (10-16 s). It
  is not the production page's first render; that number needs the built bundle (`notre serve` on the CLI's embedded
  assets), and is the next measurement, not this one.

## Measured 2026-11-30 after row-cache fix

Apple M1 Pro, macOS, Node 24.21.0, `node verification/bench/web-open/open.ts 500 20`, one run: `deriveMs` 0.2 ms, `windowMs` 0 ms, 81 DOM rows. This measures one derivation; the regression test counts derivations per update.
