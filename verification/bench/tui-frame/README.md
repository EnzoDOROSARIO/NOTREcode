# The TUI's frame on a long transcript

What one frame costs when the thread is long: `view(model, theme)` derives the timeline, wraps every row to the width,
draws the screen and collects the hits; `Paint.frame` diffs it against the last screen. A terminal redraws on every key and
every streamed delta, so this is the TUI's input latency while a reply streams.

```sh
taskset -c 12-15 node --expose-gc verification/bench/tui-frame/frame.ts --messages 500 --frames 12
```

It seeds a model with `--messages` messages in the shape of a long real history (each an agent step: a paragraph, a tool
call and its result; every eighth a human turn), streams `--frames` deltas into `live.text`, and types one character
between deltas. One JSON line with `--json`; no timing assertion.

| field               | what it is                                                             |
| ------------------- | ---------------------------------------------------------------------- |
| `viewMs`            | `view()`: items, rows, screen, hits                                    |
| `paintMs`           | `Paint.frame`, the bytes that turn the last screen into this one       |
| `frameMs`           | both, which is the loop's `render()`                                   |
| `deltaMs`           | one streamed delta plus the frame it causes                            |
| `keystrokeMs`       | one typed character through `Update.apply` plus the frame, mid-stream  |
| `heapPerFrameBytes` | heap kept after a collection, per frame: garbage a frame leaves behind |

## Measured 2026-11-29

builder-wsl: AMD Ryzen 7 3800X, WSL2, Node 24.22.3, `taskset -c 12-15`, load average 22 on 16 cores. Each row is three
interleaved A/B pairs (old revision, new revision, old, new, …) at 120×40 with 12 frames, medians of the three.

| messages | `frameMs` before | after    | `keystrokeMs` before | after   |
| -------- | ---------------- | -------- | -------------------- | ------- |
| 500      | 66.4             | **5.1**  | 74                   | **4.0** |
| 2 000    | 283.7            | **10.9** | 285-329              | **6.7** |
| 5 000    | 686-839          | **15.8** | 628-765              | **9.0** |

## Measured 2026-11-29 again, on a Mac

Apple M1 Pro (`sysctl -n machdep.cpu.brand_string`), 10 cores, macOS 26.5.1, Node 24.21.0, no CPU pinning, 12 frames
each. One run per cell, old revision then new (`git stash` of the three changed files between the two passes):

| messages | `frameMs` before | after   | `keystrokeMs` before | after   |
| -------- | ---------------- | ------- | -------------------- | ------- |
| 500      | 18.6             | **1.5** | 19.9                 | **1.1** |
| 2 000    | 66.6             | **1.9** | 66.9                 | **1.3** |
| 5 000    | 175.1            | **3.6** | 170.0                | **1.9** |

The absolutes are lower than the Ryzen's because the machine is faster; the shape is the same: a frame at 5 000 messages
used to cost 49× what it costs now, and a keystroke mid-stream 91×. The 5 000-message frame is still not flat-looking
(3.6 ms against 1.5 ms at 500) because of the copy described at the end of this file.

38 rows are visible at 120×40 whatever the thread holds, so the cost was the whole history being re-wrapped per frame: a
5 000-message thread wrapped 81 877 rows to draw 38 (`transcriptOf` 429 ms of a 419 ms frame, CPU profile:
`wrapLine` 784 ms, `graphemes` 402 ms, GC 599 ms over ten frames).

Two changes, both in `apps/tui/src/app/`:

1. `timeline.ts` splits the items into the posted half and the streaming tail and caches the posted half (items, rows,
   blocks, the speaker/answer the tail continues from) keyed on the identities it was built from, plus the last whole
   transcript. A frame that streamed one delta now rebuilds one item, not the history.
2. `transcript-viewport.ts` takes the rows a block holds as the drawn rows (`DrawnRow` carries `aliases` and
   `selectable`), so a window is a slice of the blocks' own rows instead of a fresh object per row of the whole
   transcript, and `window()` returns the window with the index it starts at, which the view used to recover by counting
   every row from the start of the transcript.

What is left at 5 000 messages (~16 ms) is the copy of the posted row array into the transcript the view slices
(`[...posted.rows]`, 81 877 entries) and the geometry walk over 9 376 blocks. A window that never materializes the whole
row list is the next chunk; it needs `Transcript` to hand the view a window instead of a full array, so it is a wider
change than this one. `plans/31-deferred.md` carries it.
