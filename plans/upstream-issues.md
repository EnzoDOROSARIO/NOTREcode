# Upstream issues

Bugs found in dependencies, how notrecode copes with each, and a draft issue for the user to file. Once a release carries a fix, upgrade, delete the local patch or workaround, and drop the row.

| #   | Library                         | Bug                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Local handling                                                                                                                                                                                                                                                                                     | Status                                                                                                                                                                                   |
| --- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 4   | `bun` 1.4.2                     | `bun build --target=bun` (and so `--compile`) drops the namespace binding of `export * from "<external>"` in a non-entry module: the output calls `__reExport(exports_x, ws)` with no `ws` in scope, so the first import of that module throws `ReferenceError: ws is not defined`. Reached in notrecode through `@effect/platform-node-shared/NodeWS` (`export * from "ws"`; Bun treats `ws` as a built-in), which only the server path loads: the binary's `notre serve` crashed while every other command ran. Same for `node:path`, `bun:sqlite` ([section 4](#4-bun-build-drops-the-binding-of-export--from-an-external-module)) | `apps/cli/build.ts` compiles rolldown's `dist/notre.mjs`, which has no `export *` from an external left; regression tests [bundle-serve.system.test.ts](../apps/cli/test/bundle-serve.system.test.ts) and the LKG gate's `serve` check ([lkg.system.test.ts](../apps/cli/test/lkg.system.test.ts)) | filed as [oven-sh/bun#49600](https://github.com/oven-sh/bun/issues/49600) (2026-11-25, generic repro only); once a release fixes it, compiling the sources again is optional             |
| 5   | `@effect/ui` pkg.pr.new 4d6d7ec | A `Component.lazy` child that resolves outside a flush runs `Kernel.settle`, which builds its children before `place()` while `afterCommit` sees no scheduled flush: element mounts start on detached nodes. The kit Dialog's `hideOthers` then hides the dialog's own ancestor (`aria-hidden`, or `inert` on Effect-TS/ui main), so a lazily loaded dialog that opens on its first render is unreachable. Needs a lazy child with no provided Layer                                                                                                                                                                                  | `patches/@effect__ui@0.0.0.patch` backports effect 4.2.1's `wake(owner.tree)` at the top of `settle`; regression check in [prompts-panel.system.test.ts](../apps/web/test/prompts-panel.system.test.ts) (one reachable alert dialog)                                                               | not filed: fixed in `effect` 4.2.1 (`effect/ui`), the standalone repro passes there and on Effect-TS/effect main; Effect-TS/ui is archived. Drop the backport when moving to `effect/ui` |
| 6   | `node` 24.22.3                  | `node --run <script>` exits 0 when a signal ends the script (SIGTERM, SIGKILL), and 1 for any other exit code than 0, so a killed command reads as a success. A shell reports 143 and 137. Seen on macOS and Linux                                                                                                                                                                                                                                                                                                                                                                                                                    | `tooling/land/child-end.ts` (bookmark `l-host-death-by-exit`) starts the script of a `node --run` step directly and reads its own code or signal                                                                                                                                                   | Not filed: the duplicate search and a run on the latest Node are still to do, and filing waits on the owner (`^f7nrn0sg`)                                                                |

## 4. `bun build` drops the binding of `export * from` an external module

Bun 1.4.2, macOS arm64, 2026-11-25. Two files, no dependencies:

```js
// shared.js
export * from 'ws'

// main.js
import { WebSocketServer } from './shared.js'
console.log(typeof WebSocketServer)
```

```sh
bun main.js                                            # function
bun build --target=bun --outdir out main.js && bun out/main.js
# ReferenceError: ws is not defined
```

The output keeps the side-effect import but not the namespace it re-exports:

```js
// shared.js
var exports_shared = {}
__reExport(exports_shared, ws) // `ws` is never declared
import 'ws'
```

The same happens with `export * from "node:path"` (`node_path is not defined`) and `export * from "bun:sqlite"`
(`bun_sqlite is not defined`), and when `shared.js` is reached through a dynamic import (the module is wrapped in
`__esm`). Expected: an `import * as ws from "ws"` next to the `__reExport`. Draft issue title: "bun build: `export *
from` an external/built-in module in a non-entry file emits `__reExport` of an undeclared namespace".

## 6. `node --run` exits 0 when a signal ends the script

Node 24.22.3, macOS arm64, 2026-12-25. One file, no dependencies:

```json
{ "scripts": { "term": "kill -TERM $$", "kill": "kill -KILL $$", "three": "exit 3" } }
```

```sh
node --run term; echo $?    # 0, expected 143
node --run kill; echo $?    # 0, expected 137
node --run three; echo $?   # 1, expected 3
```

Not checked yet: the latest Node release and its default branch, and whether the tracker already has it. Draft issue
title: "node --run exits 0 when the script is terminated by a signal".
