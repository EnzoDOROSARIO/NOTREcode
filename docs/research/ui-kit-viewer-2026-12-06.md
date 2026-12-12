# A component kit viewer without Storybook (2026-12-06)

The owner asked for an easy way to see and search every component of the shared kit and every token, as a plugin panel.
References studied first (replicate-best), then built as `plugins/ui-kit`.

## References

1. **Panda Studio** (`~/.references/panda/packages/studio/src`, read): a left sidebar of token pages (colors, font sizes,
   radii, spacing…), a theme toggle and a theme selector above it, a filter over token name, property and value
   (`components/colors.tsx`), a semantic color as one swatch per condition side by side labelled `light` / `dark` in a
   corner tag (`semantic-color.tsx`), radii as 80 px squares with the token and its value under each (`radii.tsx`), an
   empty state per page when the config has no tokens of a kind.
2. **shadcn/ui docs** ([ui.shadcn.com/docs/components/button](https://ui.shadcn.com/docs/components/base/button), fetched):
   a sidebar of components under section headings, a search at the top; each page a title, a one-line description, a
   preview box with its code behind a tab and a copy button, an installation/import block, a usage block, examples each
   as preview + code, then the API reference (props table).
3. **Ladle** ([ladle.dev/docs/addons](https://ladle.dev/docs/addons/), fetched): a toolbar of addons — dark theme, width,
   right-to-left, story source, actions, controls — every addon's state kept in the URL; "no viewport addon, use your
   browser's dev tools"; the story first and the navigation second for accessibility; no iframes; stories code-split.
4. **Radix Themes playground** _(recall)_: one long page of every component in its variants, repainted by a theme panel
   (appearance, accent, radius, scaling) without leaving the page.
5. **YumCSS dev tooling** (`~/dev/yumcss/packages/devtools`, read): a Vite DevTools dock with Inspector, Style graph,
   Tokens (resolved variables from `yumcss.interop.json`), Migration, Diagnostics, Performance. Serve-only; nothing in
   `node_modules/yumcss` itself lists tokens, but the preset object carries `tokens` and `tokenVariables`, which is what
   the kit reads.
6. **Histoire** _(recall)_: variants of one story in a grid, a controls panel, responsive width presets.

## Element by element

| Element                    | Best at it             | notrecode before                          | Verdict                                                                                |
| -------------------------- | ---------------------- | ----------------------------------------- | -------------------------------------------------------------------------------------- |
| Sidebar of sections        | shadcn                 | `/?gallery`: one long page, no navigation | Copy: token groups, then components by group, with counts                              |
| Search                     | Panda, shadcn          | none                                      | Copy: one filter over component words and token name, variable, value                  |
| Example = preview + code   | shadcn                 | gallery: previews only                    | Copy: each example a card, Code toggle, Copy                                           |
| Usage + props              | shadcn                 | none                                      | Copy: usage block with Copy, props table when declared                                 |
| Scheme / theme switch      | Ladle, Radix           | page-wide only                            | Adapt: repaint the preview with the theme's `--notre-*` values, page untouched         |
| Width                      | Ladle (none), Histoire | none                                      | Adapt: Fill / 390 px; phone media rules stay the browser's device mode (Ladle)         |
| Actions log                | Ladle                  | gallery: a `pressed N` counter            | Copy: the last six actions at the foot                                                 |
| Swatch per condition       | Panda                  | none                                      | Copy: light and dark side by side with a corner tag                                    |
| Radii squares, type sample | Panda                  | none                                      | Copy                                                                                   |
| State in the URL           | Ladle                  | none                                      | Copy: search, item, scheme, theme, width per panel (`PanelUrl`)                        |
| Controls (live props)      | Ladle, Histoire        | none                                      | Skip for now: examples are fixed variants; a props editor needs a Schema per component |

## What none of them do that notrecode needs

1. Components declare examples as data next to themselves, and a check fails when a shared component has none.
2. The same catalog is an operation (`kit.catalog`), so an agent picks a component, a variant or a token by query.
3. A plugin adds its components by exporting `./kit-entries`; the viewer names no component.

## Left open

1. `/?gallery` (`apps/web/src/web/gallery-page.ts`) stays: it runs without a kernel and draws shell parts (`apps/web/src/web/ui/parts.ts`) that plugins cannot import. Converge once those parts move to `@notrecode/web-plugin` (plans/31-deferred.md).
2. A popover or dialog an example opens renders in the top layer and keeps the page's scheme.
3. Runtime-installed plugins cannot add kit entries yet: the source table is generated from the workspace.
4. The dock layout has no live example: loading its view from any lazy chunk folds the thread view's chunk into the web entry (71 kB → 111 kB gz, measured); the page itself shows it.
