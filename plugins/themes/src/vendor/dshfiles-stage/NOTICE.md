# dshfiles scene and pond stage

From the owner's dshfiles (`plugins/@dshfiles/ui-styles`, MIT, `package.json` `"license": "MIT"`) @ `407c8cf6`
(scene canvas last changed in `85b21e97`, pond worker in `b50117e3`).

| File                                                            | dshfiles source              |
| --------------------------------------------------------------- | ---------------------------- |
| `compile.ts`, `matrix.ts`, `model.ts`, `render.ts`, `view.ts`   | `src/scene-canvas/*`         |
| `worker.ts` (the scene worker)                                  | `src/scene-canvas/worker.ts` |
| `pond-worker.ts`, `pond-protocol.ts`, `graphics.ts`             | `src/pond-*.ts`, `graphics.ts` |

The compiler reads a scene's animated SVG once in the page (each moving part a picture, each CSS animation a track of
sampled values); the scene worker places those pictures on an `OffscreenCanvas`. The pond worker draws koipond
(`../koipond`) with three.js on WebGL2 and refuses a software renderer. maocode changes only the import extensions
(`.js` → `.ts`) and the koipond paths; the page side (dshfiles `scene-stage.ts`, `pond-stage.ts`) is reimplemented
against maocode's decoration contract in `../../theme/scene-motion.ts` and `../../theme/pond-motion.ts`.
