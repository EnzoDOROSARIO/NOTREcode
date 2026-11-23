import { contribute, definePlugin } from '@maocode/kernel'
import { Effect, Option } from 'effect'
import { toolsExecute } from './operations.ts'
import { type Emit, hang } from './worker-events.ts'

/**
 * Test-only seam, added as a plugin: the run under test is unchanged. Reports each tool execution and
 * blocks before/after a given tool call so a test can SIGKILL the process at an exact point.
 */
export const crashPoints = (options: { readonly pauseBefore: Option.Option<string>; readonly pauseAfter: Option.Option<string>; readonly emit: Emit }) =>
  definePlugin({
    id: 'crash-points',
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(toolsExecute).around({
        name: 'pause',
        band: 'outermost',
        wrap: next => input =>
          Effect.gen(function* () {
            const key = input.idempotencyKey.split('/').at(-1)
            if (key !== undefined && Option.contains(options.pauseBefore, key)) {
              yield* options.emit({ type: 'paused', at: 'before', key })
              return yield* hang
            }
            const result = yield* next(input)
            yield* options.emit({ type: 'tool-executed', key, outcome: result.outcome })
            if (key !== undefined && Option.contains(options.pauseAfter, key)) {
              yield* options.emit({ type: 'paused', at: 'after-side-effect', key })
              return yield* hang
            }
            return result
          }),
      }),
    ]),
  })
