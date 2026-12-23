import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Host } from '@notrecode/host'
import { Effect, FileSystem, Layer } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { makeGrepChild } from '../src/grep-child.ts'
import { GrepSearch } from '../src/grep-search.ts'

describe('fs.grep search', () => {
  it('sends a pattern with a repeat or a group to the child, and searches plain text, escapes and classes here', () => {
    for (const pattern of ['answer', 'a\\.b', 'a\\+b\\(', '[*+?({]', '[\\]+]', '^\\bfoo|bar$', 'a.b']) assert.isFalse(GrepSearch.canRunAway(pattern), pattern)
    for (const pattern of ['(a+)+$', 'a.*b', '\\w+', 'colou?r', 'a{2,}', '(?=a)', '[a]+', '\\\\+']) assert.isTrue(GrepSearch.canRunAway(pattern), pattern)
  })

  it.live('kills the child whose pattern runs away', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'grep-child-' })
      yield* fs.writeFileString(`${root}/line.txt`, `${'a'.repeat(60)}b\n`)
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const pids: Array<number> = []
      // The real spawner, remembering which process it started.
      const recording = Layer.succeed(
        ChildProcessSpawner.ChildProcessSpawner,
        ChildProcessSpawner.make(command => Effect.tap(spawner.spawn(command), handle => Effect.sync(() => pids.push(Number(handle.pid))))),
      )
      const child = yield* makeGrepChild().pipe(Effect.provide(recording))
      assert.isDefined(child, 'a checkout has the entry beside the module')
      if (child === undefined) return
      const request = { root, files: ['line.txt'], pattern: '(a+)+$', ignoreCase: false, limit: 10, lineChars: 100, fileBytes: 1_000 }
      const stopped = yield* Effect.flip(child({ request, timeoutMs: 1_000 }))
      assert.isTrue(stopped.timedOut)
      assert.lengthOf(pids, 1)
      assert.isFalse(yield* (yield* Host).isAlive(pids[0] ?? 0), 'nothing keeps searching after the answer')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
