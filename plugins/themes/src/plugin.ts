import { definePlugin } from '@notrecode/kernel/plugin'
import { contributeUi, type ThemeContribution } from '@notrecode/runtime-contracts/ui'
import { Effect } from 'effect'
import { themeCatalog as generated } from './catalog.gen.ts'

/**
 * notrecode's own example of an animated Canvas 2D theme (`./theme/glyph-reef.ts`): Night Reef's glyph mosaic drawn live,
 * in Night Reef's colours, which already hold WCAG AA over that water.
 */
const glyphReefOf = (nightReef: ThemeContribution): ReadonlyArray<ThemeContribution> =>
  nightReef.dark === undefined
    ? []
    : [
        {
          _tag: 'Theme',
          plugin: 'themes',
          id: 'glyph-reef',
          title: 'Glyph Reef',
          description: 'Night Reef drawn live: a glyph-tiled turtle and ray glide and glow, plankton twinkling round them. Made for dark windows.',
          provenance: {
            source:
              'notrecode plugins/themes/src/theme/glyph-reef-scene.ts; picture: Night Reef from anthropics/claude-plugins-official theme-examples @ 893173fb (Apache-2.0, Copyright Anthropic, PBC); colours: dshfiles gallery Night Reef',
            license: 'MIT (colours, code), Apache-2.0 (picture)',
          },
          dark: {
            colors: nightReef.dark.colors,
            decoration: { module: '@notrecode/themes/theme/glyph-reef', name: 'glyph-reef', animation: { fps: 60, continuous: true } },
          },
        },
      ]

/**
 * Koi Mosaic drawn live (`./theme/koi-mosaic.ts`) instead of the compiled SVG, which drew about 5 frames a second on Linux
 * and stepped its koi a tile at a time; its night half takes Koi Pond's dark colours, which hold WCAG AA over teal water.
 */
const koiMosaicOf = (theme: ThemeContribution): ReadonlyArray<ThemeContribution> => {
  const night = generated.find(entry => entry.id === 'koi-pond')?.dark
  if (theme.light === undefined || night === undefined) return [theme]
  return [
    {
      ...theme,
      description: 'A tiled koi pond from above: three koi glide under lily pads, glints and rings on the water. Made for light and dark.',
      provenance: {
        source: `notrecode plugins/themes/src/theme/koi-mosaic-scene.ts; ${theme.provenance.source}`,
        license: 'MIT (colours, code), Apache-2.0 (picture)',
      },
      light: {
        colors: theme.light.colors,
        decoration: { module: '@notrecode/themes/theme/koi-mosaic', name: 'koi-mosaic', animation: { fps: 60, continuous: true } },
      },
      dark: {
        colors: night.colors,
        decoration: { module: '@notrecode/themes/theme/koi-mosaic', name: 'koi-mosaic-night', animation: { fps: 60, continuous: true } },
      },
    },
  ]
}

/** The ported themes, in the order Settings › Appearance offers them after the built-in ones; Glyph Reef after Night Reef. */
export const themeCatalog: ReadonlyArray<ThemeContribution> = generated.flatMap(theme =>
  theme.id === 'night-reef' ? [theme, ...glyphReefOf(theme)] : theme.id === 'koi-mosaic' ? koiMosaicOf(theme) : [theme],
)

/**
 * The dshfiles themes as UI contributions: the page offers each one in Settings › Appearance and paints it from these
 * colours; turning the plugin off leaves the built-in themes. It adds no operation and loads no code: a theme's
 * decoration is a lazy `./theme/*` chunk the page imports only while that theme is shown.
 */
export const themesPlugin = () =>
  definePlugin({
    id: 'themes',
    version: '0.1.0',
    setup: Effect.succeed([contributeUi({ plugin: 'themes', entries: themeCatalog })]),
  })
