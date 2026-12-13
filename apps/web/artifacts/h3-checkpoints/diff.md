# Checkpoints: the diff a row reads, and the row that owns it

Work order H3 (`gh3-3-checkpoint-diff-race`). The Checkpoints panel
(`apps/web/src/web/views/islands/checkpoints-component.ts`) shows one thread's rewind points, the files and patch since
one, and a Rewind behind a confirmation. Two Diff buttons could be clicked in a row, and the panel kept one
`diffOf`/`diff` pair: whichever answer landed last took the selection, so a person who clicked B could end up reading A's
patch under A while B looked broken. The panel also drew nothing while a diff was being read.

## What the change does

1. A Diff click is a request owned by the island instance. `ClickedDiff` records `diffOf` and `diffLoading`;
   `LoadedDiff` and `DiffFailed` carry the checkpoint id they settle and change the Model only when it is the selected
   one. A stale answer, success or failure, leaves the Model as it was, so B stays selected and B's row keeps reading.
2. The selected row says it is reading: `[data-checkpoint-diff-loading="<id>"]`, `role="status"`, a visually hidden
   "Reading the diff…" and a pulse skeleton that keeps the row's height instead of collapsing it.
3. The patch keeps its own scroll: `max-height: 320px`, `overflow: auto`, `overscroll-behavior: contain`, so a long
   line at 390 px scrolls inside the patch instead of panning the panel.

The rewind confirmation, `Rewound` navigation and the list's selection contract are untouched.

## Proof (deterministic, no browser)

`apps/web/test/checkpoint-diff-race.effect.test.ts`:

| Test                                                        | What it pins                                                                                                            | Before the fix              |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| story: an answer that lands after another Diff click        | after `ClickedDiff cp1` then `ClickedDiff cp2`, a late `LoadedDiff cp1` leaves `diffOf = cp2` and `diff = null`         | **red**: `diffOf` was `cp1` |
| story: a stale diff failure leaves the selected row reading | a late `DiffFailed cp1` leaves `error = ''`, `diffOf = cp2`, `diffLoading = true`                                       | red (no request state)      |
| story: the selected row keeps its own failure as the alert  | `DiffFailed` for the selected checkpoint still becomes the panel's alert                                                | red (message absent)        |
| scene: the row reading its diff says so                     | `[data-checkpoint-diff-loading="cp2"]` inside row `cp2` exists while it reads, and a late patch for `cp1` draws nowhere | **red**: nothing matched    |
| story: two islands keep their own selected checkpoint       | two mounted instances hold `diffOf cp1` and `diffOf cp2` at once                                                        | green (guard)               |

Red, on the unchanged component: `pnpm exec vitest run apps/web/test/checkpoint-diff-race.effect.test.ts` → 2 failed |
1 passed, at `assert.strictEqual(s.model.diffOf, 'cp2')` (the late answer wrote `cp1`) and at
`[data-checkpoint-diff-loading="cp2"]` (the row drew no loading state).
Green, with the change: the same command → 5 passed.
The seam suites still pass: `test/checkpoints.effect.test.ts` 10/10 and `test/checkpoints-scenes.test.ts` 11/11.

## Captures (four files, not taken in this workspace)

The dispatch for this workspace bars browsers (the owner is using the Mac), so the four PNGs below are **not** in this
change. They are what a capture run on the assigned host must produce, one scripted fixture, both viewports and both
schemes:

| File                | Viewport | Scheme | What it must show                                                                                                                |
| ------------------- | -------- | ------ | -------------------------------------------------------------------------------------------------------------------------------- |
| `desktop-light.png` | 1280×800 | light  | two checkpoint rows; the older row's Diff clicked, then the newer row's: the newer row's skeleton and the older row with no diff |
| `desktop-dark.png`  | 1280×800 | dark   | the same, dark theme                                                                                                             |
| `phone-light.png`   | 390×844  | light  | the same, plus the patch scrolled inside its own box with the panel not panning sideways                                         |
| `phone-dark.png`    | 390×844  | dark   | the same, dark theme                                                                                                             |

Recipe on the assigned host (the existing harness, `apps/web/test/islands.system.test.ts` and
`apps/web/test/scene-captures.system.test.ts`): scratch home with `NOTRECODE_SCRIPTED_MODEL` (no tokens), one project,
open a thread, send two messages so the thread records two checkpoints, open Checkpoints from the palette, click the
older row's Diff and then the newer row's, and capture while the newer row reads (`[data-checkpoint-diff-loading]`
attached, `[data-checkpoint-diff]` absent) and again once it settles. `NOTRECODE_SCREENSHOTS=1` writes the four cells at
1280×800 and 390×844.

## Limits

- happy-dom has no layout engine: the 390 px claim above is a CSS reading (`overflow: auto`, `overscroll-behavior:
  contain` on the patch), not a measured box. The capture run is what measures it.
- The race is proven on the reducer and on a mounted scene; the PNGs would be the same states on the served app.
