import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { StepRecords } from '../src/authoring.ts'

/** A tool definition as the model advertises it; a type alias so it is also a JSON value. */
type Spec = {
  readonly name: string
  readonly description: string
  readonly parameters: { readonly type: 'object'; readonly properties: Record<string, { type: string }> }
}

const spec = (name: string, type: string): Spec => ({
  name,
  description: `Does ${name}.`.repeat(8),
  parameters: { type: 'object', properties: { [name]: { type } } },
})

/** What a step record stored before the per-definition cache: two recursive sweeps over the same definitions. */
const rawToolHashes = (tools: ReadonlyArray<Spec>) => ({
  fingerprint: StepRecords.fingerprint(tools),
  byName: Object.fromEntries(tools.map(tool => [tool.name, StepRecords.fingerprint(tool)])),
})

describe('tool fingerprints', () => {
  it.effect('are the same hashes a record stored when every definition was swept each step', () =>
    Effect.sync(() => {
      const tools = [spec('path', 'string'), spec('count', 'integer'), spec('pattern', 'string')]
      assert.deepStrictEqual(StepRecords.toolFingerprints(tools), rawToolHashes(tools))
    }),
  )

  it.effect('hash a definition object once, and hash a new object on its own content', () =>
    Effect.sync(() => {
      const tools = [spec('path', 'string'), spec('count', 'integer')]
      const first = StepRecords.toolFingerprints(tools)
      const kept = tools[0]
      if (kept === undefined) return
      // The agent loop keeps one spec object per operation across the steps of a turn: editing its content in place
      // changes no hash, because the object was already hashed. A new object with the same content is hashed again.
      kept.parameters.properties.path = { type: 'number' }
      assert.strictEqual(StepRecords.toolFingerprints(tools).byName.path, first.byName.path)
      assert.notStrictEqual(StepRecords.toolFingerprints([spec('path', 'number'), spec('count', 'integer')]).byName.path, first.byName.path)
    }),
  )
})
