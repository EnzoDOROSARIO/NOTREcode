# Every theme on light and dark: renders, looks, frame rate (2026-12-06)

Owner round 40 (img6–8): Koi Mosaic moved at ~5 fps on the Linux Chrome of `notre-live` and its koi looked broken; Koi
Pond swam at 60 but the frosted band round the composer looked bad over it; ten gallery themes (Night Reef, Snow Pines,
Braille Stars, Block Clouds, Vector Range, Departure Board, Blueprint, Deep Water, Aurora, Ember) showed flat colour.

## 1. Causes, one at a time

| Symptom                                   | Cause                                                                                                                                                                                                                                                                                                                                                    | Evidence                                                                                            |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Ten themes flat                           | They have only a dark half. On a light page the painter read their missing light half: default light colours, no decoration. Honu Lagoon and Koi Mosaic had the same on a dark page. Not a scene that failed to load.                                                                                                                                    | `apps/web/test/theme-single-scheme.test.ts` red before the fix; `catalog.gen.ts` (no `light:` key)  |
| Koi Mosaic ~5 fps on Linux                | The gallery scenes' canvas took the full device ratio (2560×1600 for 1280×800 @2, more on a large Linux display) and their worker composited full-window layers every frame. Chrome on Linux often rasterises 2D canvases on the CPU while WebGL stays on the GPU, which is why Koi Pond (WebGL) swims at 60 on the same machine. The worker was pegged. | `verification/bench/theme-frames` on SwiftShader (the CPU path): Koi Mosaic ~10–17 fps, worker 58–96 % of a core |
| Not the cause                             | `OffscreenCanvas` and the worker work (frames arrive, the page's main thread stays under 1 %); `devicePixelRatio` matters only through the canvas size above; the stage allocates a few small matrices per node per frame, far below the pixel cost (an 2.7× smaller canvas doubled Snow Pines).                                                         | same traces                                                                                         |
| Koi Mosaic's fish looked weird            | The theme-examples SVG steps each koi a whole tile per step by design (`steps()`), and on a 30 fps cap with skipped frames that read as a broken jump.                                                                                                                                                                                                   | vendored `koi-mosaic.ts` (removed)                                                                  |
| The band round the composer               | dshfiles' reading veil: the theme's background at 70 % under the column, 48 px wider, sides masked over 32 px, and on a new thread a 130 px fade above and below. Over a picture it reads as a blurred smudge.                                                                                                                                           | `base.css` before; the old system test asserted exactly one masked band                             |
| Phones showed flat colour for most scenes | The scenes draw their art in the right gutter of a 1600-wide board and the picture was cropped to its centre.                                                                                                                                                                                                                                            | 390 px captures before                                                                              |

## 2. References and what was taken

| Product                                                                              | What it does                                                                                                                           | Taken                                                                                            |
| ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| [play.core](https://github.com/ertdfgcvb/play.core) (ertdfgcvb), demoscene ASCII art | A program answers one cell at a time from its coordinates and the time; shapes are distance fields, so motion is continuous on a grid. | Koi Mosaic's koi: smooth spines, each tile asks what covers its centre, edges fade tile by tile. |
| Claude Code `theme-examples` Koi Mosaic                                              | 20 px tile grid, a quiet glyph per tile, kohaku and showa koi, lily pads with a lotus.                                                 | Grid, glyphs, colours, pads (Apache-2.0).                                                        |
| [Arc](https://arc.net) _(recall)_                                                    | The page is a card over the coloured frame; the frame shows round it, never through text.                                              | The thread's column is one sheet over the art.                                                   |
| [Raycast](https://www.raycast.com) _(recall)_                                        | A floating bar with its own surface over any wallpaper; nothing dims the wallpaper round it.                                           | A new thread has no sheet: the composer card and its chips carry their own surfaces.             |
| VS Code colour themes _(recall)_                                                     | A theme is light or dark; picking a dark one makes the window dark.                                                                    | A single-scheme theme paints its scheme whatever the mode.                                       |
| dshfiles `readingVeilCss`                                                            | The masked, blurred band.                                                                                                              | Dropped: the owner rejected it; no mask or filter over a moving picture.                         |
| Apple aquarium screensavers, macOS aerials _(recall)_                                | Full-bleed motion, text only on solid widgets.                                                                                         | Same principle as Arc: solid surfaces for text.                                                  |

## 3. Every theme, before → after

`verification/bench/theme-frames/frames.ts`, M4 MacBook, scratch instance (dev build), Playwright Chromium, 4 s trace. Cells are fps:
desktop 1280×800 @2 on the GPU / on SwiftShader (the CPU path, standing for Linux with a blocklisted 2D canvas) / SwiftShader with
4× CPU throttling / phone 390×844 @3 on SwiftShader. "Renders" and "looks" come from the 1280 and 390 captures of the new
thread and of a thread with messages, looked at for every row (`after2/*.png` of this run, not committed).

| Theme                           | Mode  | Renders before → after            | Looks after                               | fps before                 | fps after                  |
| ------------------------------- | ----- | --------------------------------- | ----------------------------------------- | -------------------------- | -------------------------- |
| Koi Mosaic                      | light | ✓ → ✓                             | pale mosaic pond, three koi glide, pads   | ~10–17⚠ (5 on Linux)       | 60 / 60 / 60 / 60          |
| Koi Mosaic                      | dark  | ✗ flat → ✓ (new half)             | night pond, same koi                      | –                          | 60 / 60 / 60 / 60          |
| Koi Pond                        | light | ✓ → ✓                             | no band; sheet beside the pond            | 58 / still / still / still | 60 / still / still / still |
| Koi Pond                        | dark  | ✓ → ✓                             | same                                      | 60 / still / still / still | 60 / still / still / still |
| Halftone                        | light | ✓ → ✓                             | dots breathe bottom right                 | 24 / 24 / 24 / 24          | 24 / ⚠ / 24 / 24           |
| Halftone                        | dark  | ✓ → ✓                             | same on night stock                       | 24 / 24 / 23 / 24          | 24 / 18⚠ / 14⚠ / 24        |
| Plotter Tide                    | light | ✓ → ✓                             | contour lines right                       | 30 / 29 / 30 / 30          | 60 / 60 / 60 / 60          |
| Plotter Tide                    | dark  | ✓ → ✓                             | same                                      | 30 / 30 / 30 / 30          | 60 / 60 / 60 / 60          |
| Dither Dunes                    | light | ✓ → ✓                             | dunes and red sun right                   | 24 / 7 / 6 / 12            | 25 / 12 / 12 / 8           |
| Dither Dunes                    | dark  | ✓ → ✓                             | same at night                             | 23 / 7 / 7 / 15            | 26 / 16 / 10 / 8           |
| Paper Garden                    | light | ✓ → ✓                             | flower and leaves right                   | 30 / 30 / 29 / 30          | 60 / 59 / 50 / 46          |
| Paper Garden                    | dark  | ✓ → ✓                             | kraft                                     | 30 / 30 / 24 / 30          | 60 / 51 / 48 / 43          |
| Honu Lagoon                     | light | ✓ → ✓                             | turtle and island right                   | 30 / 30 / 28 / 30          | 60 / 60 / 60 / 59          |
| Honu Lagoon                     | dark  | ✗ flat → ✓ (its light)            | same                                      | –                          | as light                   |
| Night Reef                      | dark  | ✓ → ✓                             | turtle, ray, reef                         | 30 / 22 / 19 / 29          | 60 / 37 / 34 / 38          |
| Night Reef                      | light | ✗ flat → ✓ (its dark)             | same                                      | –                          | as dark                    |
| Glyph Reef                      | dark  | ✓ → ✓                             | live turtle and ray                       | 60 / 48 / 49 / 43          | 60 / 55 / 59 / 58          |
| Glyph Reef                      | light | ✗ flat → ✓ (its dark)             | same                                      | –                          | as dark                    |
| Snow Pines                      | dark  | ✓ → ✓                             | pines, snowfall                           | 30 / 11 / 10 / 19          | 60 / 32 / 33 / 33          |
| Snow Pines                      | light | ✗ flat → ✓ (its dark)             | same                                      | –                          | as dark                    |
| Braille Stars                   | dark  | ✓ → ✓                             | braille starfield right                   | 16 / 11 / 10 / 14          | 22 / 15 / 15 / 14          |
| Braille Stars                   | light | ✗ flat → ✓ (its dark)             | same                                      | –                          | as dark                    |
| Block Clouds                    | dark  | ✓ → ✓                             | teletext clouds and moon                  | 30 / 25 / 25 / 28          | 60 / 47 / 45 / 55          |
| Block Clouds                    | light | ✗ flat → ✓ (its dark)             | same                                      | –                          | as dark                    |
| Vector Range                    | dark  | ✓ → ✓                             | wireframe ridge                           | 30 / 23 / 21 / 30          | 60 / 44 / 43 / 49          |
| Vector Range                    | light | ✗ flat → ✓ (its dark)             | same                                      | –                          | as dark                    |
| Departure Board                 | dark  | ✓ → ✓                             | split-flap glyphs right                   | 6 / 7 / 6 / 6              | 7 / 7 / 6 / 7              |
| Departure Board                 | light | ✗ flat → ✓ (its dark)             | same                                      | –                          | as dark                    |
| Blueprint                       | dark  | ✓ → ✓                             | orbit drawing                             | 30 / 27 / 28 / 30          | 60 / 60 / 60 / 60          |
| Blueprint                       | light | ✗ flat → ✓ (its dark)             | same                                      | –                          | as dark                    |
| Deep Water                      | dark  | ✓ → ✓                             | caustic gradient                          | 30 / 18 / 16 / 20          | 60 / 42 / 32 / 36          |
| Deep Water                      | light | ✗ flat → ✓ (its dark)             | same                                      | –                          | as dark                    |
| Aurora                          | dark  | ✓ → ✓                             | aurora curtains top                       | 30 / 18 / 16 / 21          | 60 / 40 / 40 / 47          |
| Aurora                          | light | ✗ flat → ✓ (its dark)             | same                                      | –                          | as dark                    |
| Ember                           | dark  | ✓ → ✓                             | embers glow                               | 30 / 26 / 23 / 27          | 60 / 58 / 56 / 56          |
| Ember                           | light | ✗ flat → ✓ (its dark)             | same                                      | –                          | as dark                    |
| Dracula                         | dark  | ✓ → ✓                             | night sky (CSS on the compositor, ~69 Hz) | CSS                        | CSS                        |
| Dracula                         | light | ✓ (Alucard: no picture by design) | plain                                     | –                          | –                          |
| Neutral and the built-in themes | both  | no picture by design              | plain                                     | –                          | –                          |

Departure Board, Braille Stars, Dither Dunes, Block Clouds and Halftone animate in CSS `steps()`: they commit a frame
only when a step changes, so their rate is below the budget by design. Koi Pond refuses software WebGL by design and shows
its still picture on the CPU path. Halftone's two ⚠ cells are single runs where the page reloaded mid-trace.

## 4. Left open

1. On the CPU path Dither Dunes (12), Braille Stars (15) and Snow Pines (32) still fall short of 60: the stage composites
   whole-canvas layers for each masked group. Dirty rectangles per layer, or an adaptive canvas that halves itself when
   frames run long, would close it (`plans/31-deferred.md`).
2. The numbers are an M4 with SwiftShader standing in for a Linux CPU path; the owner's cachyos Chrome was not traced
   (_unverified_ there).
3. Theme cards still show swatches; r37c adds real preview thumbnails.

## Adaptive canvas scale (r43, 2026-12-06)

Every animated theme's worker (`serveThemeScene` and the scene worker) now steps its canvas through 1, 0.75, 0.5 and 0.35
of its pixels while its frames stay late (`AdaptiveResolution` in `@notrecode/web-plugin/theme-scene-resolution`: median
tick gap over 1.25× the budget or median draw over the budget across 30 ticks), and back up after 4 s of draws under 40%
of the budget (the wait doubles each time an up step had to be undone). `node verification/bench/theme-frames/frames.ts`, software
profile (SwiftShader), 1280×800@2, Apple M4, scratch instance, 6 s each:

| theme                | fps before → after | median gap ms | p95 gap ms    | scene worker % of a core |
| -------------------- | ------------------ | ------------- | ------------- | ------------------------ |
| Dither Dunes (light) | 16 → 23.8          | 59.3 → 35.1   | 80.6 → 83.4   | 97.6 → 35                |
| Braille Stars (dark) | 22 → 28.5          | 28.1 → 16.9   | 141.1 → 116.5 | 50.4 → 25.1              |
| Snow Pines (dark)    | 33.5 → 57.6        | 26.9 → 16.7   | 44.8 → 23.1   | 92.2 → 58.7              |

Dither Dunes and Braille Stars step (`steps()`), so their frame rate stays under the budget by design; the share of a
core is the number that moved. The owner's cachyos Chrome was not traced (_unverified_ there).
