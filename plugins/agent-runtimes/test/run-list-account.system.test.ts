import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentRun } from '@notrecode/agent-loop'
import { agentExternalAccount } from '@notrecode/agent-runtime-contracts/accounts'
import { runCliIn } from '@notrecode/cli-testing'
import { recordOutput } from '@notrecode/cli-testing/recording'
import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Effect, Ref } from 'effect'
import { scratch, session } from './harness.ts'

/**
 * `notre runs list` on a home where a thread's second turn moved to another account: the real CLI, recorded under
 * `plugins/agent-runtimes/artifacts/` with `NOTRECODE_SCREENSHOTS=1`.
 */
describe('the run list after a turn moved to another account', () => {
  it.live(
    'each row names the account its turn ran on',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const leased = yield* Ref.make('work')
        const accounts = definePlugin({
          id: 'fixture-accounts',
          version: '1.0.0',
          operations: [agentExternalAccount],
          setup: Effect.succeed([
            contribute(agentExternalAccount).impl({
              name: 'lease',
              run: () => Effect.map(Ref.get(leased), account => ({ account, environment: {} })),
            }),
          ]),
        })
        const thread = yield* session(
          { ...dirs, mode: 'claude', plugins: [accounts] },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const thread = yield* kernel.invoke(threadsCreate, { title: 'moved' })
            const turn = (text: string) =>
              Effect.andThen(
                kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text }] }),
                kernel.invoke(agentRun, { threadId: thread.id, agent: 'claude-code', wait: true }),
              )
            yield* turn('first')
            yield* Ref.set(leased, 'spare')
            yield* turn('second')

            return thread
          }),
        )

        // Newest first: the second turn's input still names `work`, the account of the session it could not continue.
        const listed = yield* runCliIn({ home: dirs.home, project: dirs.workspace, args: ['runs', 'list', '--thread', thread.id], columns: 100 })
        const rows = listed.output.split('\n').filter(line => line.includes('completed'))
        assert.deepStrictEqual(
          rows.map(row => /\b(?:work|spare)\b/u.exec(row)?.[0]),
          ['spare', 'work'],
          listed.output,
        )
        yield* recordOutput({
          directory: 'plugins/agent-runtimes/artifacts',
          name: 'run-list-account',
          command: 'notre runs list --thread <thread>   # the second turn moved from work to spare',
          text: listed.output,
          replace: [
            [thread.id.slice(0, 8), '<thread>'],
            ...rows.map((row, index): readonly [string, string] => [row.trim().slice(0, 8), `<run-${2 - index}>`]),
          ],
        })
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Two fake CLI turns, the SQLite boot and one boot of the CLI.
    30_000,
  )
})
