import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { tasks } from '../tasks.ts'

const Manifest = Schema.fromJsonString(Schema.Struct({ scripts: Schema.Record(Schema.String, Schema.String) }))

/**
 * The landing gate asks the cache for the format check (owner, 2026-12-06: a landing's checks take at most 3 minutes). A
 * cached pass is only as true as its roots: a tree `fmt:check` formats that the task does not hash would serve an old
 * pass for a file nobody formatted.
 */
describe('cache tasks', () => {
  it.effect('fmt-check hashes every tree fmt:check formats', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = path.resolve(import.meta.dirname, '../../..')
      const manifest = yield* Schema.decodeUnknownEffect(Manifest)(yield* fs.readFileString(path.join(root, 'package.json')))
      const script = manifest.scripts['fmt:check'] ?? ''
      const formatted = script
        .replace(/--config \S+/u, '')
        .split(/\s+/u)
        .filter(word => word !== '' && word !== 'oxfmt' && !word.startsWith('-'))
      const task = tasks.find(each => each.name === 'fmt-check')
      assert.isDefined(task, 'a fmt-check task')
      assert.deepStrictEqual(task?.command, ['node', '--run', 'fmt:check'])
      // A top-level file (README.md, AGENTS.md, the formatter config) is an input of every task already.
      const directories = formatted.filter(entry => !entry.includes('.'))
      assert.deepStrictEqual(
        directories.filter(dir => !task?.roots.includes(dir)),
        [],
      )
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
