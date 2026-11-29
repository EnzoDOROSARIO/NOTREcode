import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { runsGet } from '@maocode/runs/contracts'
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

/**
 * The picker's choice is a choice about the next turns, and the first message starts one. Picking an agent there and then
 * typing created the thread with the configured default: the status bar said `agent second`, the run did not. The choice
 * travels with the `CreateThread` command so the run that message starts carries it, as a later turn on the same thread
 * already did.
 */
describe('the agent picked before the first message', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect(
      'runs the thread-creating message on the picked agent, not on the configured default',
      () =>
        Effect.gen(function* () {
          const home = yield* scratchHome({
            plugins: { builtin: { 'agent-loop': { config: { agents: [{ id: 'default' }, { id: 'second' }] } } } },
          })
          const connection = localConnection({ home, project: null, capabilities: ['models', 'agent-loop'] })
          yield* Effect.addFinalizer(() => connection.close)
          const term = yield* makeTestTerminal({ columns: 100, rows: 30 })
          const frames = yield* makeFrames
          yield* runTui({ connection, color: '256', onFrame: frames.onFrame }).pipe(Effect.provideService(Terminal.Terminal, term.terminal), Effect.forkScoped)
          yield* frames.until(seen => seen.model.connection === 'ready')

          // The keys a person presses: `/agent`, down to the second agent, return. The status bar confirms the choice.
          yield* term.type('/agent')
          yield* term.press('return')
          yield* frames.until(seen => seen.model.overlay._tag === 'Picker' && seen.model.agents.length > 1)
          yield* term.press('down', 'return')
          const picked = yield* frames.until(seen => seen.model.choice.agent === 'second')
          assert.include(picked.text, 'agent second for the next turns')

          yield* term.type('who answers this?')
          yield* term.press('return')
          const started = yield* frames.until(seen => seen.model.selected !== null && seen.model.run !== null)
          const runId = started.model.run?.runId
          if (runId === undefined) return assert.fail('the first message started a run')
          // `agent.run { wait: false }` answers before the forked turn writes its run row: read it once the turn answered.
          yield* frames.until(seen => seen.model.messages.some(message => message.author.kind === 'agent'), { timeoutMs: 20_000 })
          const detail = yield* connection.invoke(runsGet, { runId })
          assert.strictEqual(detail.threadId, started.model.selected)
          assert.strictEqual(detail.kind, 'agent.turn', 'the run is the native loop turn')
          assert.include(JSON.stringify(detail.input), '"agent":"second"', 'the run carries the picked agent')
        }).pipe(Effect.scoped),
      30_000,
    )
  })
})
