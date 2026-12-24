import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Path } from 'effect'
import { makeCoreClosure } from '../core-closure.ts'

describe('a server start', () => {
  // reason: parses every module a server with its default plugins loads (over a thousand files) once
  it.effect(
    'loads no browser drawing code',
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path
        const root = path.resolve(yield* path.fromFileUrl(new URL('../../../', import.meta.url)))
        const closure = yield* makeCoreClosure(root)
        const { found, files } = yield* closure.browserCodeAtStart()

        assert.isAbove(files, 1_000, 'the walk reaches the plugins behind their built-in entries')
        assert.deepStrictEqual(
          found.map(chain => chain.join(' → ')),
          [],
          'every server now holds this drawing code in memory from its start. Move what the server needs (names, readers, schemas) into a module without it, and import that from both sides',
        )
      }).pipe(Effect.provide(NodeServices.layer)),
    30_000,
  )
})
