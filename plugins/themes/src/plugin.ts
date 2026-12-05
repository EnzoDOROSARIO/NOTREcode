import { definePlugin } from '@maocode/kernel'
import { contributeUi, type ThemeContribution } from '@maocode/runtime-contracts/ui'
import { Effect } from 'effect'
import { themeCatalog as generated } from './catalog.gen.ts'

/** The ported themes, in the order Settings › Appearance offers them after the built-in ones. */
export const themeCatalog: ReadonlyArray<ThemeContribution> = generated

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
