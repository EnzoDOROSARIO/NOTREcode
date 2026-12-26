import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { runCliIn } from '@notrecode/cli-testing'
import { recordOutput } from '@notrecode/cli-testing/recording'
import { scratch } from '@notrecode/cli-testing/scratch'
import { Effect, Schema } from 'effect'

const Created = Schema.Struct({ id: Schema.String })

/**
 * `notre only-reads <thread>` before and after a person sets the thread to only read. `NOTRECODE_SCREENSHOTS=1` records
 * the session in `plugins/agent-loop/artifacts/only-reads.txt`.
 */
describe('notre only-reads', () => {
  it.live(
    'says a thread may change files, then that it only reads',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const notre = (...args: ReadonlyArray<string>) =>
          Effect.gen(function* () {
            const result = yield* runCliIn({ home: dirs.home, project: dirs.project, args })
            assert.isTrue(result.success, `${args.join(' ')}\n${result.output}${result.failure?.message ?? ''}`)

            return result
          })
        const created = yield* notre('threads', 'new', 'checkout', '--json')
        const thread = Schema.decodeUnknownSync(Created)(JSON.parse(created.stdout)).id
        const set = ['config', 'set', 'approvals.onlyReads', 'true', '--thread', thread]

        const before = yield* notre('only-reads', thread)
        assert.strictEqual(before.output.trim(), 'only reads: off')
        const changed = yield* notre(...set)
        const after = yield* notre('only-reads', thread)
        assert.strictEqual(after.output.trim(), 'only reads: on')

        yield* recordOutput({
          directory: 'plugins/agent-loop/artifacts',
          name: 'only-reads',
          command: 'notre only-reads <thread>',
          text: `${before.output}$ notre ${set.join(' ')}\n${changed.output}$ notre only-reads ${thread}\n${after.output}`,
          replace: [
            [thread, '<thread>'],
            [dirs.root, '<tmp>'],
          ],
        })
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Four commands, each booting the CLI runtime in-process.
    60_000,
  )
})
