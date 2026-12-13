import { contribute, contributeEach } from '@notrecode/kernel/contribution'
import { definePlugin } from '@notrecode/kernel/plugin'
import { migrate } from '@notrecode/storage'
import { Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { maxLibraryCharacters, maxPrompts, promptsList, promptsRemove, promptsSave } from './contracts.ts'
import { makeLibrary } from './library.ts'
import { migrations } from './store.ts'
import { promptsPanel, savedPromptsCommand } from './ui-metadata.ts'

/**
 * The plugin configuration (`plugins.builtin.prompt-stash.config` once a runtime lists it). Both bounds default to the
 * values the DSH plugin shipped, so installing the plugin changes nothing until a configuration narrows them.
 */
export const PromptStashOptions = Schema.Struct({
  /** Rows the library keeps; a write past it returns `limit` and changes nothing. Default 50. */
  maxPrompts: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1_000 }))).annotate({
    description: 'Rows the library keeps; a write past it returns `limit` and changes nothing. Default 50.',
  }),
  /** Total title + body characters the library keeps; a write past it returns `limit` and changes nothing. Default 450 000. */
  maxLibraryCharacters: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1_000, maximum: 10_000_000 }))).annotate({
    description: 'Total title + body characters the library keeps; a write past it returns `limit` and changes nothing. Default 450 000.',
  }),
})
export type PromptStashOptions = typeof PromptStashOptions.Type

/**
 * Saved prompts over SQLite, migrated from `@dshfiles/prompt-stash` (MIT). Setup needs the `SqlClient` the entry point
 * provides and applies this plugin's migrations; the library snapshot lives in the setup scope, so a reload rebuilds it
 * from the table.
 */
export const promptStashPlugin = (options: PromptStashOptions = {}) =>
  definePlugin({
    id: 'prompt-stash',
    version: '0.1.0',
    operations: [promptsList, promptsSave, promptsRemove],
    setup: Effect.gen(function* () {
      const settings = yield* Schema.decodeUnknownEffect(PromptStashOptions)(options)
      const sql = yield* SqlClient.SqlClient
      yield* migrate({ plugin: 'prompt-stash', migrations })
      const library = yield* makeLibrary({
        sql,
        bounds: {
          maxPrompts: settings.maxPrompts ?? maxPrompts,
          maxLibraryCharacters: settings.maxLibraryCharacters ?? maxLibraryCharacters,
        },
      })

      return [
        contribute(promptsList).impl({ name: 'sqlite', strength: 'default', run: input => library.list(input) }),
        contribute(promptsSave).impl({ name: 'sqlite', strength: 'default', run: input => library.save(input) }),
        contribute(promptsRemove).impl({ name: 'sqlite', strength: 'default', run: input => library.remove(input) }),
        // Its panel: selected by id, not through `@notrecode/docklayout/contracts`, so a kernel without the layout plugin
        // keeps this entry and the plugin never depends on the layout package.
        contributeEach({
          select: operation => operation.id === 'ui.contributions',
          build: () => ({
            phase: 'finalize',
            name: 'ui-prompts',
            map: (entries: ReadonlyArray<unknown>, input: { readonly slot?: string | undefined }) =>
              Effect.succeed(input.slot === undefined ? [...entries, promptsPanel, savedPromptsCommand] : entries),
          }),
        }),
      ]
    }),
  })
