> Status (2026-11-30): **superseded, history only**. Phase 2 of [30-effect-ui.md](../30-effect-ui.md) landed 2026-11-29
> as written below; on 2026-11-30 the owner's pre-release rule removed the coexistence it describes. The plugin UI API
> now has one version: a `Module` source has no `version` key and every module's default export answers
> `{ component, events }` ([docs/guide/plugin-author.md §4b](../../docs/guide/plugin-author.md#4b-user-interface-panels-and-slots)).
> Nothing below is current.

# Plan: the plugin UI API v2 (a `Module` body may be an Effect UI component)

Owner: the `PREFERRED` row "Plugin UI API v2" of [30-effect-ui.md](../30-effect-ui.md), built to that plan's §6 item 2
("needs its own short plan").

## 1. The shape, and why

A `Module` body is prebuilt ES module text in a plugin's `ui/` folder, read over `ui.module` and imported by the page
(`packages/docklayout/src/sources.ts`). It receives `PluginUiApi` and returns `api.hosted({...})`: a Foldkit body
(`packages/docklayout/src/hosted.ts`). A v2 body draws with Effect UI instead. Three constraints decide the shape:

1. **The module cannot import a framework.** Its source is imported from a `data:` URL, so a bare specifier has no
   resolver. Everything it draws with arrives on the api object, as `Schema`, `Effect`, `Command` and `Mount` already do.
2. **docklayout cannot own Effect UI.** It is part of the page's entry chunk, and `apps/web/test/bundle-budget.test.ts`
   asserts no `/node_modules/@effect/ui/` module is in an initial chunk. The page therefore supplies the namespaces and
   the hosting; docklayout only asks for them.
3. **A page that does not support v2 must not break.** `api.version` is the page's capability, not declared data the
   module has to match: a module built for both reads `api.version === 2` and falls back to `api.hosted({...})`, which
   is exactly today's v1 page.

So the version *is* declared, once, in the contribution (`source: { _tag: 'Module', path: 'ui/x.js' }`),
because the page must know before it calls the factory whether to load Effect UI's chunks and hand over the namespaces.
`api.version === 2` then tells a module built for both hosts which shape to return, and the page keeps working with a
module that answers the other shape.

How the whole path runs:

```
source.version === 2  →  entry.effectUi.load()          (page: a lazy chunk with @effect/ui, @effect/ui/html)
                      →  default(api) with version: 2   (module: returns { component, events })
                      →  entry.effectUi.host({...})     (page: hostedIsland, a Foldkit body around the island)
                      →  registry.load(key)             (layout: unchanged, it hosts a `Body`)
```

Why the island is the right v2 body: it is what the page already does for its own views (`effect-ui/island.ts`,
`views/island-host-body.ts`), it keeps one Effect UI root per panel instance rather than a second Elm runtime inside
the layout, and the panel's events still travel as `Body.panelRequest` (`OpenPanel`), so the layout is unchanged.

## 2. Changes

1. `packages/docklayout/src/contracts.ts`: `UiSource.Module` gains optional `version: 2`; nothing else on the wire.
2. `packages/web-plugin/src/module.ts` (new): `PluginModuleApiV2` — the v2 additions (`version`, `ui`, `html`) and the
   `PluginIslandModule` a v2 factory answers with. It lives in `web-plugin` because that package is already "what a
   plugin's UI needs, with no web-app dependency", and it already depends on `@effect/ui`.
3. `packages/docklayout/src/sources.ts`: `pluginUiApi` stays v1; a `Module` entry declaring `version: 2` gets
   `{ ...api, version: 2, ui, html }` and its island is handed to `effectUi.host`. A factory that returns a hosted body
   still works; one that returns neither is refused naming both shapes and how to fix it.
4. `apps/web/src/web/effect-ui/plugin-module.ts` (new): the page's half — `load()` (two dynamic imports, so Effect UI
   stays in a lazy chunk) and `host()` (`hostedIsland`). `apps/web/src/web/plugin-ui.ts` passes it.
5. `docs/guide/plugin-author.md` §4: a v2 module, its declaration, and the `api.version` fallback.

## 3. Tests (failing first)

1. `packages/docklayout/test/registry.test.ts`: a declared-v2 `Module` on a page with no Effect UI bridge is refused
   with a message naming the module and telling the user to update the web app; `version` round-trips the
   `ui.contributions` schema (`2` accepted, `3` refused).
2. `apps/web/test/plugin-module.effect.test.ts` (happy-dom): one module source, written for both hosts, served from a
   real `ui/` folder over a real kernel; declared v2 it is hosted as an island (its `OpenPanel` arrives as the body's
   `panelRequest`), declared v1 the same module loads through `api.hosted`.
3. `apps/web/test/bundle-budget.test.ts` already pins Effect UI out of the initial chunks: the v2 path must not change
   that (it runs unchanged).

## 4. Progress

| Chunk | What                                                             | State           | Evidence                                                                                                                                                                                                |
| ----- | ---------------------------------------------------------------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | `version` on `UiSource.Module`, the v2 api face in `web-plugin`   | done 2026-11-29 | `vitest packages/docklayout/test/registry.test.ts` 12/12: the version survives the encode, a version the page does not know still decodes; `node --run regen` regenerated `packages/sdk` (`version?: number`) |
| 2     | docklayout asks the page for the namespaces and the hosting       | done 2026-11-29 | red first: a declared-v2 module reached `ui.module` and died there instead of being refused; green: `registry.load` refuses, naming the module and the upgrade, before it reads the file                     |
| 3     | the page's bridge (`apps/web/src/web/effect-ui/plugin-module.ts`) | done 2026-11-29 | red first: the import did not resolve; green: `vitest apps/web/test/plugin-module.effect.test.ts` 2/2 — one module source hosted as a v2 island (its `OpenPanel` becomes the body's `panelRequest`) and as a v1 body |
| 4     | author guide                                                     | done 2026-11-29 | `docs/guide/plugin-author.md` §4, item 3                                                                                                                                                                |

Traps found:

1. `Schema.optionalKey(Schema.Number)` renders in the generated SDK as `number | "Infinity" | "-Infinity" | "NaN"`;
   `Schema.Int` keeps the wire type `number` (`packages/sdk/src/generated/operations.ts`).
2. A version the page does not know must not fail the decode: `ui.contributions` decodes as one array, so one newer
   entry would cost the page every plugin's UI. Hence `version` is an `Int` and anything but `2` is hosted as v1.
3. `docklayout` reaches `@effect/ui`'s types through `@maocode/web-plugin/module` rather than importing it: the page
   owns the runtime, and `test/bundle-budget.test.ts` fails if Effect UI rides an initial chunk.

Resume here: nothing left in this plan. Phase 3b (thread panel, timeline, composer, palette) is next in
[30-effect-ui.md](../30-effect-ui.md); a first-party module moves to v2 one plugin at a time, each its own change, once
phase 4 removed Foldkit's `hosted` from the page — until then both shapes are hosted.
