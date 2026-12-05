# @maocode/themes

Every theme of the owner's DSH plugins (dshfiles `@dshfiles/ui-styles`), as `Theme` UI contributions the web UI offers
in Settings › Appearance next to its built-in ones (graphite, warm, high contrast). A theme is data: dshfiles' seventeen
colour roles per scheme, where it comes from and under which licence, and an optional decoration drawn behind the
conversation. `@maocode/design/theme` places the roles on maocode's semantic colors and fits every text role to WCAG
AA; turning the plugin off leaves the built-in themes.

| Theme                                                                                                                    | Schemes     | Decoration                                |
| ------------------------------------------------------------------------------------------------------------------------ | ----------- | ----------------------------------------- |
| Neutral, Slate blue, Moss, Warm contrast (dshfiles presets; Warm stone is maocode's `default`)                           | light, dark | none                                      |
| Dracula (dark, the [spec](https://draculatheme.com/spec)'s Classic) and Alucard (light)                                  | light, dark | night sky in dark (`theme/night-sky`)     |
| Koi Pond                                                                                                                 | light, dark | koipond's Natural look (`theme/koi-pond`) |
| Halftone, Plotter Tide, Dither Dunes, Paper Garden                                                                       | light, dark | a scene per scheme (`theme/scene`)        |
| Honu Lagoon, Koi Mosaic                                                                                                  | light       | a scene (`theme/scene`)                   |
| Night Reef, Snow Pines, Braille Stars, Block Clouds, Vector Range, Departure Board, Blueprint, Deep Water, Aurora, Ember | dark        | a scene (`theme/scene`)                   |

## Decorations

A decoration is a `./theme/*` export whose default is `defineThemeDecoration` (`@maocode/web-plugin/theme-decoration`): the
page hands it an element behind the conversation and loads the chunk only while its theme shows. It holds still unless
the person turns motion on (`web.theme.motion`, off by default) and the system does not ask for reduced motion: a
scene then shows its resting picture (its own reduced-motion rules applied always), the night sky its stars at full
brightness.

## Provenance

1. Colours: generated from dshfiles @ `637e0b47` (MIT) by `scripts/port-dshfiles.ts`
   (`node plugins/themes/scripts/port-dshfiles.ts ~/dev/dshfiles` rewrites `src/catalog.gen.ts`); each theme's
   `provenance` names its source and licence.
2. Scenes: Claude Code `theme-examples` @ `893173fb`, Apache-2.0, unchanged under `src/vendor/theme-examples`
   (`NOTICE.md`, `LICENSE`).
3. Koi Pond's picture: [koipond](https://github.com/Himanshu-Sangshetti/koipond) @ `c651e3f4`, MIT, under
   `src/vendor/koipond` (`NOTICE.md`, `LICENSE`).

## Tests

`pnpm exec vitest run plugins/themes/test`: every theme decodes as a contribution, every text role of every scheme of
every theme keeps 4.5:1 (rings and field edges 3:1), every decoration is one of this package's exports, and every scene
is one self-contained SVG with a resting picture.
