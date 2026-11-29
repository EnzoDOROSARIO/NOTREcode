import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@maocode/kernel'
import { Effect, Schema } from 'effect'
import { scratch, session } from './harness.ts'

/**
 * The Best-of panel (`ui-metadata.ts`): the best-of plugin declares a panel kind, an Effect UI island, so the palette
 * opens a fan-out's candidates without the page paying for the panel's code until it is drawn. From the panel a person
 * sees what `bestof.compare` ranked, keeps one attempt and discards the others, or cancels a fan-out still running.
 *
 * The first block reads the declaration through the real layout plugin (`ui.contributions`, on by default in the
 * runtime); the scenes after it drive the component itself, and `best-of.test.ts` proves what the operations do.
 */

/** Every turn says nothing: this file reads the declaration and draws fixtures, it runs no attempt. */
const turns: ReadonlyArray<never> = []

/** A contribution entry as the shell reads it: a panel kind naming the island module it draws. */
const PanelKind = Schema.Struct({
  _tag: Schema.Literal('PanelKind'),
  plugin: Schema.String,
  id: Schema.String,
  title: Schema.String,
  multiple: Schema.optionalKey(Schema.Boolean),
  source: Schema.Struct({ _tag: Schema.String, module: Schema.optionalKey(Schema.String) }),
})

describe('Best-of panel', () => {
  it.live(
    'the best-of plugin contributes one panel kind, drawn by its own Effect UI island',
    () =>
      Effect.gen(function* () {
        const root = yield* scratch
        yield* session(
          { home: root.home, project: root.project, turns },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const entries = Schema.decodeUnknownSync(Schema.Array(Schema.Unknown))(yield* kernel.invokeEncoded('ui.contributions', {}))
            const panels = entries.flatMap(entry => {
              const decoded = Schema.decodeUnknownOption(PanelKind)(entry)
              return decoded._tag === 'Some' && decoded.value.plugin === 'best-of' ? [decoded.value] : []
            })
            assert.deepStrictEqual(
              panels.map(panel => [
                panel.id,
                panel.title,
                panel.multiple ?? false,
                panel.source._tag,
                panel.source._tag === 'Island' ? panel.source.module : panel.source._tag,
              ]),
              // `multiple`: two Best-of panels are two independent views, which the last scene below proves.
              [['best-of', 'Best of', true, 'Island', '@maocode/best-of/ui/best-of']],
            )
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Boots the local runtime once: the layouts, threads, runs and the best-of plugin's own migration.
    30_000,
  )
})
