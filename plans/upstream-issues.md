# Upstream issues

Bugs found in dependencies, how maocode copes with each, and a draft issue for the user to file. Rows 1 and 2 are **fixed locally in `~/dev/yumcss` (commit `5dd25e96`) and wait for a release**; nothing has been filed upstream yet. Once a release carries the fixes, upgrade, delete the local patch or workaround, and drop the row.

| #   | Library        | Bug                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Local handling                                                                                                                                                                                                                                                                                   | Status                                                                                                                                                                       |
| --- | -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `yumcss` 0.0.0 | `define.preset` without its third (`web`) argument returns `web?: undefined`; under `exactOptionalPropertyTypes` `createCss` refuses it and every `css.class()` argument types as `{}` (no token or property checking)                                                                                                                                                                                                                                                                                                                                                                                                            | Workaround, no patch: the maocode preset always passes `web` ([preset.ts](../packages/design/src/preset.ts))                                                                                                                                                                                     | fixed locally in ~/dev/yumcss (commit `5dd25e96`), waiting for a release; then drop the workaround and require the fixed version                                             |
| 2   | `yumcss` 0.0.0 | `yumcssExtractVite`'s `handleHotUpdate` adds the `yumcss:css` stylesheet module to the HMR update for **any** watched file, not only files its `include` scans                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Patch [`patches/yumcss@0.0.0.patch`](../patches/yumcss@0.0.0.patch) (`patchedDependencies` in `pnpm-workspace.yaml`); regression test in [styles.test.ts](../apps/web/test/styles.test.ts)                                                                                                       | fixed locally in ~/dev/yumcss (commit `5dd25e96`), waiting for a release; drop `patches/yumcss@0.0.0.patch` after upgrading                                                  |
| 3   | `yumcss` 0.0.0 | `yumcssExtractVite({ root })` with a scan `root` other than Vite's root: `handleHotUpdate` and the preset reload call `server.ssrLoadModule` with a URL made relative to the **scan** root, which Vite resolves against its own root (`Failed to load url /apps/web/src/web/design/css.ts`), so any file change shows the error overlay                                                                                                                                                                                                                                                                                           | Same patch: both `ssrLoadModule` calls use `server.config.root`; regression test in [styles.test.ts](../apps/web/test/styles.test.ts) ("any change reloads the preset without failing")                                                                                                          | not filed, not fixed in ~/dev/yumcss yet; fix upstream (`toViteModuleUrl(file, server.config.root)`), then drop the patch hunk                                               |
| 4   | `bun` 1.4.2    | `bun build --target=bun` (and so `--compile`) drops the namespace binding of `export * from "<external>"` in a non-entry module: the output calls `__reExport(exports_x, ws)` with no `ws` in scope, so the first import of that module throws `ReferenceError: ws is not defined`. Reached in maocode through `@effect/platform-node-shared/NodeWS` (`export * from "ws"`; Bun treats `ws` as a built-in), which only the server path loads: the binary's `mao serve` crashed while every other command ran. Same for `node:path`, `bun:sqlite` ([section 4](#4-bun-build-drops-the-binding-of-export--from-an-external-module)) | `apps/cli/build.ts` compiles rolldown's `dist/mao.mjs`, which has no `export *` from an external left; regression tests [bundle-serve.system.test.ts](../apps/cli/test/bundle-serve.system.test.ts) and the LKG gate's `serve` check ([lkg.system.test.ts](../apps/cli/test/lkg.system.test.ts)) | filed as [oven-sh/bun#49600](https://github.com/oven-sh/bun/issues/49600) (2026-11-25, generic repro only); once a release fixes it, compiling the sources again is optional |

## Local fix verification

In `~/dev/yumcss` (commit `5dd25e96`):

1. `pnpm --filter yumcss run test:types` → tstyche 175/175 plus `tsc --noEmit -p tests/fixtures/exact-optional` (the repro without `web` and its two `@ts-expect-error` style checks compile under `exactOptionalPropertyTypes`; reverting the type fix makes it fail with TS2379).
2. `pnpm --filter yumcss run test` → first suite 96 files / 1 132 tests passed, including the two new HMR guards in `tests/vite-integration.test.ts`; the timing-sensitive `tsc-performance` phase timed out on a loaded machine (pre-existing, wall-clock only).
3. `pnpm --filter yumcss run typecheck` → clean. Repo `pnpm run lint` and `pnpm run format:check` still report pre-existing `unicorn(no-new-array)` errors in `tests/runtime-sheet.test.ts` and formatting in `src/css/runtime-sheet.ts`, untouched by this fix.

## 1. `define.preset` without `web` breaks `createCss` under `exactOptionalPropertyTypes`

**Why a workaround and not a patch.** The bug only bites a preset defined without `web`. Ours defines globals, so passing `web` is complete and costs nothing; the earlier `{ ...preset, web: preset.web ?? {} }` restatement was redundant and is gone. A preset without globals (or a shipped preset, below) would need the patch in the draft.

**Reproduction** (tsrs 7.1.0-beta.tsrs4 and tsc 7.0.2, `strict` + `exactOptionalPropertyTypes`):

```ts
import { createCss } from 'yumcss/css'
import { csstypePreset, define, presetConditions, type CsstypePreset } from 'yumcss/preset'

const config: CsstypePreset['_config'] = {}
const theme = define.theme({ config, tokens: define.tokens({ colors: { red: '#f00' } }) })
const preset = define.preset(theme, { conditions: presetConditions, properties: { $all: true, color: { $tokens: 'colors' } } })
const css = createCss(preset) // TS2379: Types of property 'web' are incompatible. Type 'undefined' is not assignable to type 'PresetWeb'.
css.class({ color: 'red' }) // also an error: the style type collapsed to Nested<{}>
createCss(csstypePreset) // same TS2379: every shipped preset (default, csstype, tailwind, panda, chakra, shadcn) declares `web?: undefined`
```

**Draft issue (yumcss):**

> **`define.preset` without a `web` argument is rejected by `createCss` under `exactOptionalPropertyTypes`**
>
> `define.preset(theme, preset)` returns `{ …; web?: TWeb }` with `TWeb` defaulting to `undefined`, so the result has `web?: undefined`. `CssPreset` declares `web?: PresetWeb`; with `exactOptionalPropertyTypes: true`, `undefined` is not assignable to `PresetWeb`, so `createCss(preset)` fails with TS2379 and the returned `css.class` parameter degrades to `Nested<{}>`: valid styles become errors and nothing is token-checked. The shipped presets (`defaultPreset`, `csstypePreset`, `tailwindPreset`, `pandaPreset`, `chakraPreset`, `shadcnPreset`) carry the same generated `web?: undefined` and fail the same way.
>
> Fix: in `define.preset`'s return type, `web?: Exclude<TWeb, undefined>` (an omitted `web` becomes `web?: never`, assignable to `web?: PresetWeb`); the shipped preset declarations regenerate as `web?: never`. A type test compiling `createCss(define.preset(theme, preset))` and `createCss(csstypePreset)` under `exactOptionalPropertyTypes` would keep it fixed.
>
> Tested patch (declarations only): `dist/types/define-preset.d.ts` `web?: TWeb` → `web?: Exclude<TWeb, undefined>`; `dist/preset/*.d.ts` `web?: undefined` → `web?: never`. After it, only the intended errors remain (`color: 'blue'` is not a token, `notAProp` is not a property).

## 2. `yumcssExtractVite` pushes a stylesheet update for every watched file

**Why a patch.** The workaround was `server.watch.ignored: ['**/artifacts/**', '**/.runtime/**', '**/dist/**']` in [vite-config.ts](../apps/web/src/vite-config.ts). It is partial: any other watched non-source change (a SQLite file outside `.runtime`, a `README.md`, a `.tmp/` scratch file, a plugin's data file) still pushed a CSS update into the open page, which re-applies the stylesheet and races with Playwright screenshots. The patch fixes the cause, so the ignore list is removed.

**Reproduction** (Vite 8.3.8, a dev server with `yumcssExtractVite(css)` and the `yumcss:css` module loaded, calling the plugin's `handleHotUpdate`):

| Changed file               | Unpatched                     | Patched                                 |
| -------------------------- | ----------------------------- | --------------------------------------- |
| `artifacts/desktop-01.png` | `[\0yumcss:css.css]` (update) | `undefined` (Vite's default: no update) |
| `.runtime/home/maocode.db` | `[\0yumcss:css.css]` (update) | `undefined`                             |
| `src/web/main.ts`          | `[\0yumcss:css.css]`          | `[\0yumcss:css.css]`                    |

`apps/web/test/styles.test.ts` › "only a change to a scanned source pushes a stylesheet update" fails against the unpatched package (`["\0yumcss:css.css"]` for the `.png`) and passes with the patch.

**Draft issue (yumcss):**

> **`yumcssExtractVite` (and `yumcssUnpluginCss` under Vite) push a stylesheet HMR update for files outside `include`**
>
> `handleHotUpdate` always appends the `\0yumcss:css.css` virtual module to the returned modules, whatever `ctx.file` is. Vite calls the hook for every watched file, so writing a screenshot, a SQLite database or any non-source file under the root sends a CSS update to every open page. The extractor's own `include`/`exclude` (default `/\.(?:[cm]?[jt]sx?|vue|svelte|astro)$/`, excluding `node_modules`, `dist`, `.git`) already says which files can change the sheet.
>
> Fix: return early (letting Vite apply its default) when the file is neither a composition dependency nor scanned:
>
> ```js
> // css-core.js: expose the workspace filter
> isScanned(file) { return workspace.isScanned(file.split(/[?#]/u, 1)[0]) },
> // vite/css.js handleHotUpdate, after the composition check
> if (!compositionChanged && !core.isScanned(ctx.file)) return
> // unplugin.js yumcssUnpluginCss vite.handleHotUpdate
> if (!core.isScanned(ctx.file)) return
> ```
>
> Composition modules (the preset, `css.ts`) stay covered by the `compositionChanged` branch, so editing the preset still reloads the sheet.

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
