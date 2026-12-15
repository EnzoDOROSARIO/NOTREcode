import { definePlugin } from '@notrecode/kernel/plugin'
import { contributeUi } from '@notrecode/runtime-contracts/ui'
import { Effect } from 'effect'
import type { TimestampsOptions } from './settings.ts'
import { stampEntries } from './ui-metadata.ts'

/**
 * Timestamps: every message, tool call and turn card in the timeline shows its time, quiet and muted, the full date in
 * its tooltip. The timeline only draws the slots and hands each one its row's time; with `show: off` this plugin
 * contributes nothing and no row draws a time.
 */
export const timestampsPlugin = (options: TimestampsOptions) =>
  definePlugin({
    id: 'timestamps',
    version: '0.1.0',
    setup: Effect.sync(() => {
      const show = options.show ?? 'absolute'
      return show === 'off' ? [] : [contributeUi({ plugin: 'timestamps', entries: stampEntries(show) })]
    }),
  })
