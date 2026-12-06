import { definePlugin } from '@maocode/kernel'
import { contributeUi, type ThemeContribution } from '@maocode/runtime-contracts/ui'
import { Effect } from 'effect'
import { themeCatalog as generated } from './catalog.gen.ts'

/**
 * maocode's own example of an animated Canvas 2D theme (`./theme/glyph-reef.ts`): Night Reef's glyph mosaic drawn live,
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
              'maocode plugins/themes/src/theme/glyph-reef-scene.ts; picture: Night Reef from anthropics/claude-plugins-official theme-examples @ 893173fb (Apache-2.0, Copyright Anthropic, PBC); colours: dshfiles gallery Night Reef',
            license: 'MIT (colours, code), Apache-2.0 (picture)',
          },
          dark: { colors: nightReef.dark.colors, decoration: { module: '@maocode/themes/theme/glyph-reef', name: 'glyph-reef', animation: { fps: 60 } } },
        },
      ]

/** The ported themes, in the order Settings › Appearance offers them after the built-in ones; Glyph Reef after Night Reef. */
export const themeCatalog: ReadonlyArray<ThemeContribution> = generated.flatMap(theme => (theme.id === 'night-reef' ? [theme, ...glyphReefOf(theme)] : [theme]))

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
