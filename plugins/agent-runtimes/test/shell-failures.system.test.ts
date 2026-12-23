import { assert, describe } from '@effect/vitest'
import { agentRun } from '@notrecode/agent-loop'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect, Schema } from 'effect'
import { firstBootInSetup, live, spawns, threadWith, withSession } from './harness.ts'

const Signals = Schema.Struct({
  signals: Schema.Array(Schema.Struct({ key: Schema.String, hits: Schema.Number, samples: Schema.Array(Schema.Json) })),
})

describe('shell failures of a CLI turn', () => {
  firstBootInSetup()

  live(
    'a glob zsh refused reaches the friction ledger as its kind, without the command or its output',
    () =>
      withSession('claude', () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('shell-no-match')
          yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code', wait: true })
          // By id: this package does not depend on self-improve, which the runtime loads as a built-in.
          const { signals } = Schema.decodeUnknownSync(Signals)(yield* kernel.invokeEncoded('improve.signals', { kind: 'failure', limit: 200 }))
          const signal = signals.find(each => each.key === 'failure:shell:no-matches-found')
          assert.strictEqual(signal?.hits, 1)
          assert.notInclude(JSON.stringify(signals), 'private-name')
        }),
      ),
    spawns(1),
  )
})
