import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { runCliIn } from '@notrecode/cli-testing'
import { recordOutput } from '@notrecode/cli-testing/recording'
import { scratch } from '@notrecode/cli-testing/scratch'
import { Effect } from 'effect'

/** The regular check on the command line, on an installation where nothing is set up: recorded as `artifacts/installation.txt`. */

/** The machine's name, load and free disk are the recording host's: the recording keeps the shape of the line. */
const anyMachine = (text: string) =>
  text.replace(
    /^(machines +)\S+: load \w+ \([\d.]+ on \d+ cores\), free disk \w+ \(\d+ GB\)$/gmu,
    '$1<machine>: load <level> (<load> on <n> cores), free disk <level> (<n> GB)',
  )

describe('notre catch-up installation', () => {
  it.live(
    'a fresh installation gets its first check, with this machine in it and no error',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const result = yield* runCliIn({ home: dirs.home, project: dirs.project, args: ['catch-up', 'installation'] })
        assert.isTrue(result.success, `${result.output}${result.failure?.message ?? ''}`)
        assert.include(result.stdout, 'first check since the server started')
        // No landing queue here: its two reads fail for one reason, which is said once.
        assert.lengthOf(result.stdout.match(/^landing +unknown: /gmu) ?? [], 1, result.stdout)
        assert.match(result.stdout, /^machines +\S+: load /mu)
        yield* recordOutput({
          directory: 'plugins/catch-up/artifacts',
          name: 'installation',
          command: 'notre catch-up installation   # a fresh installation: the first check lists everything',
          text: anyMachine(result.output),
          replace: [[dirs.root, '<tmp>']],
        })
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // One in-process CLI command, booting the runtime with every plugin on a fresh SQLite home.
    30_000,
  )
})
