# koipond

From [Himanshu-Sangshetti/koipond](https://github.com/Himanshu-Sangshetti/koipond/tree/c651e3f4b17ed8900469607b3fade7da2722fc3f),
commit `c651e3f4b17ed8900469607b3fade7da2722fc3f`, under the [MIT license](LICENSE), taken from dshfiles
`plugins/@dshfiles/ui-styles/src/vendor/koipond` @ `407c8cf6`.

1. `look-natural.webp` is the project's Natural preview image (`.github/assets/look-natural.webp`), unchanged: the Koi
   Pond theme's still picture (`../../theme/koi-pond.ts`).
2. `draw.ts`, `fish3d.ts`, `props3d.ts`, `sim.ts`, `stage.ts`, `water.ts` are the renderer, drawing and simulation
   modules, with dshfiles' changes (ESM import extensions, offscreen canvas types and allocation, accepting the worker's
   WebGL context, a bounded wave texture, both render-target dimensions checked before skipping a props frame). notrecode
   changes only the import extensions (`.js` → `.ts`). They need `three` (0.170.0) and run only in the pond worker
   (`../dshfiles-stage/pond-worker.ts`), a lazy asset of its own.

To update, take dshfiles' copy, carry forward the import extensions, keep this notice and the MIT licence, and check
moving pixels, reduced motion and a browser without hardware WebGL2 (the still picture stays) on a scratch instance.
