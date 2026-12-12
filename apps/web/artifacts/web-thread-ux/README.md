# Web thread UX (DSH parity) evidence

Plan: [plans/work/web-thread-ux.md](../../../../plans/work/web-thread-ux.md). Captured with
`node verification/src/scratch/main.ts shot` on a scratch home (scripted model, no tokens), light scheme, default
theme, seed: default scripted replies plus `notre -p "hello there"`.

| File                           | Viewport | Actions                                    | Expect          |
| ------------------------------ | -------- | ------------------------------------------ | --------------- |
| `composer-empty-desktop.png`   | 1280×800 | none (new-thread page)                     | `New thread`    |
| `composer-thread-desktop.png`  | 1280×800 | `--at /?panel=p1&view=thread&thread=<id>`  | `Scratch reply` |
| `composer-thread-phone.png`    | 390×844  | same                                       | `Scratch reply` |
| `composer-picker-desktop.png`  | 1280×800 | same, `--select '#model-chip'`             | `Scratch reply` |
| `composer-picker-phone.png`    | 390×844  | same                                       | `Scratch reply` |
| `composer-context-desktop.png` | 1280×800 | same, `--select '#context-meter'`          | `Scratch reply` |
| `composer-context-phone.png`   | 390×844  | same                                       | `Scratch reply` |
| `composer-effort-desktop.png`  | 1280×800 | `#model-chip`, then `[data-effort="high"]` | `Scratch reply` |

Slice 2 (working state), seed `.tmp/turns-s2.json`-style turns: `Ship the parser` answers with reasoning, then `shell_run`
calls that park on approval (`notre -p`, approval mode `ask`), approved with `notre runs approve <run>`.

| File                      | Viewport | Actions                                                        | Expect       |
| ------------------------- | -------- | -------------------------------------------------------------- | ------------ |
| `working-desktop.png`     | 1280×800 | `--at` the thread while its run is parked on approval          | `Working`    |
| `working-phone.png`       | 390×844  | same                                                           | `Working`    |
| `work-folded-desktop.png` | 1280×800 | `--at` the thread after the run ended                          | `Worked for` |
| `work-folded-phone.png`   | 390×844  | same                                                           | `Worked for` |
| `work-open-desktop.png`   | 1280×800 | same, `--select '[data-part="fold"]'`, then the Thought button | `Worked for` |
| `work-open-phone.png`     | 390×844  | same                                                           | `Worked for` |

Slice 3 (message chrome): the same thread after three more `notre -p … -r <thread> --yes` turns.

| File                 | Viewport | Actions       | Expect              |
| -------------------- | -------- | ------------- | ------------------- |
| `chrome-desktop.png` | 1280×800 | `--at` thread | `One more question` |
| `chrome-phone.png`   | 390×844  | same          | `One more question` |

Slice 4 (meter line): the same thread.

| File                | Viewport | Actions       | Expect  |
| ------------------- | -------- | ------------- | ------- |
| `meter-desktop.png` | 1280×800 | `--at` thread | `turns` |
| `meter-phone.png`   | 390×844  | same          | `turns` |

Slice 5 (dock above the card): the same thread after `notre wake <thread id> on timer 2h`.

| File               | Viewport | Actions       | Expect   |
| ------------------ | -------- | ------------- | -------- |
| `dock-desktop.png` | 1280×800 | `--at` thread | `Cancel` |
| `dock-phone.png`   | 390×844  | same          | `Cancel` |

Slice 11 (column width handle): one `notre -p "hello there"` turn, at 1440×860 in Chromium (Playwright), the handle
focused and ArrowRight pressed ten times.

| File                     | Viewport | Actions                      | Width   |
| ------------------------ | -------- | ---------------------------- | ------- |
| `width-default-1440.png` | 1440×860 | none                         | 768 px  |
| `width-wide-1440.png`    | 1440×860 | focus `#column-handle`, →×10 | 1088 px |

Slice 12 (tool rows drawn by their plugin): one scripted turn (`Check the build`: `shell_run`, `fs_read`, `fs_grep`,
then the answer) on a dev server started with `--project`, the turn's fold opened, Chromium (Playwright).

| File                     | Viewport | Rows read                                                                        |
| ------------------------ | -------- | -------------------------------------------------------------------------------- |
| `tool-views-desktop.png` | 1280×800 | Run · echo 3 tests passed · exit 0; Read · README.md; Grep · scratch · 0 matches |
| `tool-views-phone.png`   | 390×844  | the same rows                                                                    |

Slice 13 (tool bodies): one scripted turn (`Fix the greeting`: `fs_read`, `fs_edit`, `shell_run` that writes to stderr
and exits 2, `fs_grep`, then the answer) on a dev server started with `--project`, the fold and every row opened.

| File                      | Viewport  | What each opened row shows                                                             |
| ------------------------- | --------- | -------------------------------------------------------------------------------------- |
| `tool-bodies-desktop.png` | 1280×1000 | numbered lines; a red/green diff; the command, stdout, stderr, exit 2; matches by file |
| `tool-bodies-phone.png`   | 390×1400  | the same bodies                                                                        |
