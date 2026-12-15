import { contributeEach } from '@notrecode/kernel/contribution'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect } from 'effect'
import { launcherPanel } from './ui-metadata.ts'

/**
 * The new tab's launcher: one panel kind, no operation of its own. It lists the views the page can open (the shell's
 * and every enabled plugin's, through `@notrecode/web-plugin/page-panels`), so a plugin offers a view to it by declaring
 * its `PanelKind`, with a `description` for the line under its name. Turned off, a strip's `+` opens a new thread again.
 */
export const launcherPlugin = () =>
  definePlugin({
    id: 'launcher',
    version: '0.1.0',
    setup: Effect.succeed([
      // Selected by id, so a kernel without the layout plugin keeps this entry and the plugin never depends on it.
      contributeEach({
        select: operation => operation.id === 'ui.contributions',
        build: () => ({
          phase: 'finalize',
          name: 'ui-launcher',
          map: (entries: ReadonlyArray<unknown>, input: { readonly slot?: string | undefined }) =>
            Effect.succeed(input.slot === undefined ? [...entries, launcherPanel] : entries),
        }),
      }),
    ]),
  })
