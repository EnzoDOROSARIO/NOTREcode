# dshfiles scene and pond stage

From the owner's dshfiles (`plugins/@dshfiles/ui-styles`, MIT, `package.json` `"license": "MIT"`) @ `407c8cf6`
(scene canvas last changed in `85b21e97`, pond worker in `b50117e3`).

| File                                                            | dshfiles source              |
| --------------------------------------------------------------- | ---------------------------- |
| `compile.ts`, `matrix.ts`, `model.ts`, `render.ts`, `view.ts`   | `src/scene-canvas/*`         |
| `worker.ts` (the scene worker)                                  | `src/scene-canvas/worker.ts` |
| `pond-worker.ts`                                                | `src/pond-worker.ts`         |

The compiler reads a scene's animated SVG once in the page (each moving part a picture, each CSS animation a track of
sampled values); the scene worker places those pictures on an `OffscreenCanvas`. The pond worker draws koipond
(`../koipond`) with three.js on WebGL2. notrecode changes the import extensions (`.js` → `.ts`) and the koipond paths;
the pond worker's loop, protocol and software-renderer refusal (`pond-protocol.ts`, `graphics.ts`) became notrecode's
animated theme contract (`@notrecode/web-plugin/theme-scene-worker`), so the pond worker keeps only its painter. The page
side (dshfiles `scene-stage.ts`, `pond-stage.ts`) is reimplemented in `../../theme/scene-motion.ts` and
`@notrecode/web-plugin/theme-scene`. The scene worker steps its canvas scale with NOTREcode's `AdaptiveResolution` and reports
each step to the page.
