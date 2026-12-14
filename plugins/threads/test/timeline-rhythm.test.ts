import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'

/**
 * Owner 2026-12-14: "too much white space in between items now". A turn another one starts (its "Background task
 * finished" row) sat 24 px under the previous answer's own quiet action row plus the 12 px gap: about 64 px of air. It
 * now gets a person's 28 px, and the answer's quiet row hangs as it does before a person's message. Read from the
 * recipes, as the stylesheet rules are.
 */
const recipe = (source: string, name: string) => {
  const start = source.indexOf(`  ${name}: css.class({`)
  assert.isAtLeast(start, 0, `the ${name} recipe exists`)
  return source.slice(start, source.indexOf('\n  }),', start))
}

describe('the timeline rhythm between turns', () => {
  it.effect('a trigger row gets a person’s 28 px, and the answer before it hangs its quiet actions', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const source = yield* fs.readFileString(path.resolve(import.meta.dirname, '../src/ui/timeline-component.ts'))
      assert.match(recipe(source, 'trigger'), /marginTop: 2,/u)
      assert.match(recipe(source, 'actions'), /\[data-turn="agent"\]:has\(\+ :is\(\[data-turn="user"\], \[data-part="trigger"\]\)\) > &/u)
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
