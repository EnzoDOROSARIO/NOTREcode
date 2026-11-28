import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { localConnection } from '@maocode/sdk'
import { Effect } from 'effect'
import * as Terminal from 'effect/Terminal'
import { runTui } from '../src/runtime.ts'
import { makeFrames, makeTestTerminal, scratchHome } from './harness.ts'

/**
 * A fresh installation has no model account. The first message still answers: the offline demo replies and its answer
 * says how to connect one. Before the fallback lived in the agent loop, the turn failed with `AgentModelMissing` and the
 * timeline showed a banner where the answer belongs.
 */
describe('a first message on a fresh install', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect(
      'answers through the offline demo instead of drawing an AgentModelMissing banner',
      () =>
        Effect.gen(function* () {
          const home = yield* scratchHome({})
          const connection = localConnection({ home, project: null, capabilities: ['models', 'agent-loop'] })
          yield* Effect.addFinalizer(() => connection.close)
          const term = yield* makeTestTerminal({ columns: 100, rows: 30 })
          const frames = yield* makeFrames
          yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(Effect.provideService(Terminal.Terminal, term.terminal), Effect.forkScoped)
          yield* frames.until(seen => seen.model.connection === 'ready')
          yield* term.type('hi')
          yield* term.press('return')
          const answered = yield* frames.until(seen => seen.model.messages.some(message => message.author.kind === 'agent'), {
            timeoutMs: 20_000,
          })
          const answer = answered.model.messages
            .flatMap(message => message.parts)
            .flatMap(part => (part._tag === 'Text' ? [part.text] : []))
            .join(' ')
          assert.include(answer, 'offline fallback answering')
          assert.include(answer, 'Run `mao setup`')
          assert.notInclude(answered.text, 'AgentModelMissing')
          assert.strictEqual(answered.model.error, '')
        }).pipe(Effect.scoped),
      30_000,
    )
  })
})
