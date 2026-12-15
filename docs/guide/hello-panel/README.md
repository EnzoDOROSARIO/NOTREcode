# hello-panel: a plugin that adds UI

The plugin-author guide's UI example ([../plugin-author.md](../plugin-author.md#4b-user-interface-panels-and-slots)):
a `scratchpad.note` panel kind (open it from a group's menu, several times, each with its own text) and a
`statusbar.items` entry, both prebuilt modules under `ui/`, served from this folder by `serveUiFolder`. The web app
has no code for either.

1. `src/plugin.ts`: the declarations (`contributeUi`) and the folder (`serveUiFolder`).
2. `ui/note.js`, `ui/status.js`: the bodies, built on the API object the page hands them.
3. Proof: `pnpm exec vitest run docs/test/hello-panel.test.ts` (declarations, served files, refused paths, independent
   instance state) and `apps/web/test/workbench.system.test.ts` (the real app in Chromium; screenshots under
   `apps/web/artifacts/workbench/` with `NOTRECODE_SCREENSHOTS=1`).
4. Run it: `NOTRECODE_WEB_PLUGINS=docs/guide/hello-panel/src/plugin.ts pnpm --filter @notrecode/web run dev`.
5. Install it: `notre plugins add docs/guide/hello-panel` (or from the default registry, where its release is the seed). The
   manifest declares the two operations it contributes to, and `src/plugin.ts` exports them as `contracts`: an installed
   plugin runs isolated by default, and an isolated plugin's `whenLoaded` contributions match only the operations its
   entry exports. Both are what a copied example needs to work as a real plugin.
