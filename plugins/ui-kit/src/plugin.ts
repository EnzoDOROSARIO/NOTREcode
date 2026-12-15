import { contribute, contributeEach } from '@notrecode/kernel/contribution'
import { definePlugin } from '@notrecode/kernel/plugin'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { exposeTools } from '@notrecode/runtime-contracts/exposure'
import { Effect } from 'effect'
import { KitCatalogs } from './catalog.ts'
import { kitCatalog, kitOperations } from './contracts.ts'
import { kitPanel } from './ui-metadata.ts'

/**
 * The component kit viewer: `kit.catalog` lists every `./kit-entries` a package exports and the preset's tokens, and the
 * UI kit panel draws them live. Off by default: a design tool for whoever builds views, not something every agent needs
 * in its tool list.
 */
export const uiKitPlugin = () =>
  definePlugin({
    id: 'ui-kit',
    version: '0.1.0',
    operations: [...kitOperations],
    setup: Effect.succeed([
      // The one query joins the tool list once the entry is on, as its built-in entry says: `notre kit catalog`.
      whenLoaded(
        exposeTools({
          name: 'ui-kit',
          entries: [
            {
              _tag: 'Tool',
              operation: kitCatalog.id,
              title: 'UI kit catalog',
              readOnly: true,
              cli: { path: ['kit', 'catalog'] },
              render: {
                _tag: 'Text',
                lines: [
                  '{components|count} components · {tokens|count} token groups · {themes|count} themes',
                  { each: 'failures', lines: ['{source}: {message}'] },
                ],
              },
            },
          ],
        }),
      ),
      contribute(kitCatalog).impl({ name: 'kit-sources', strength: 'default', run: KitCatalogs.read }),
      // Selected by id, not through `@notrecode/docklayout/contracts`, so a kernel without the layout plugin keeps this entry.
      contributeEach({
        select: operation => operation.id === 'ui.contributions',
        build: () => ({
          phase: 'finalize',
          name: 'ui-kit-panel',
          map: (entries: ReadonlyArray<unknown>, input: { readonly slot?: string | undefined }) =>
            Effect.succeed(input.slot === undefined ? [...entries, kitPanel] : entries),
        }),
      }),
    ]),
  })
