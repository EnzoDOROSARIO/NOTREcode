import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { recordOutput, runCliIn, scratch } from './harness.ts'

describe('mao plugins conformance', () => {
  it.live(
    'runs the conformance suite on a built-in from the generated command, as text and as JSON',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const mao = (...args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args })

        const memory = yield* mao('plugins', 'conformance', 'memory')
        assert.isTrue(memory.success, memory.output)
        assert.include(memory.stdout, 'memory (builtin): conforms')
        assert.include(memory.stdout, 'ok   destructive-confirm')
        assert.include(memory.stdout, 'ok   hot-reload')
        yield* recordOutput({ name: 'plugins-conformance', command: 'mao plugins conformance memory', text: memory.output, replace: [[dirs.root, '<root>']] })

        const json = yield* mao('plugins', 'conformance', 'memory', '--json')
        assert.isTrue(json.success, json.output)
        assert.include(json.stdout, '"passed": true')

        const unknown = yield* mao('plugins', 'conformance', 'nope')
        assert.isFalse(unknown.success)
        assert.include(JSON.stringify(unknown), 'mao plugins list')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Three in-process boots of the CLI profile, each booting a scratch runtime for the run.
    60_000,
  )
})
