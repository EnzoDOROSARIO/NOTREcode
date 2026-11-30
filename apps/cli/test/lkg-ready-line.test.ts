import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Duration, Effect, Option } from 'effect'
import { untilReadyLine } from '../src/lkg/ready-line.ts'
import { scratch } from './harness.ts'

const node = globalThis.process.execPath
const ready = /^https?:\/\//u

/** Runs `untilReadyLine` on a scratch child script: the probe's deadline is the only clock here, never a sleep. */
const probe = (body: string, timeout: Duration.Input) =>
  Effect.gen(function* () {
    const dirs = yield* scratch
    const script = dirs.file('child.mjs')
    yield* dirs.writeFile(script, body)
    return yield* untilReadyLine({ command: node, args: [script], cwd: dirs.project, ready, timeout })
  })

describe('untilReadyLine', () => {
  it.live('returns the diagnostic a living child printed instead of a generic timeout', () =>
    Effect.scoped(
      probe("process.stderr.write('fatal: listen EADDRINUSE 127.0.0.1:7340\\n')\nsetInterval(() => {}, 60_000)\n", '2 seconds').pipe(
        Effect.tap(result =>
          Effect.sync(() => {
            assert.isTrue(Option.isNone(result.ready))
            assert.include(result.stderr, 'fatal: listen EADDRINUSE 127.0.0.1:7340')
          }),
        ),
      ),
    ).pipe(Effect.provide(NodeServices.layer)),
  )
})
