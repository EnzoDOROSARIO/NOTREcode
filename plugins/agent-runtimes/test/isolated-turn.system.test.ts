import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentRun } from '@notrecode/agent-loop'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { runsGet } from '@notrecode/runs'
import { messagesList, threadsCreate } from '@notrecode/threads/contracts'
import { Effect, Ref, type Scope } from 'effect'
import { type ChildProcess, ChildProcessSpawner } from 'effect/process'
import { scratch, session, type RuntimeMode } from './harness.ts'

/** Two fake CLI starts per test, plus the real SQLite boot. */
const timeout = 12_000

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => Effect.scoped(Effect.provide(test(), NodeServices.layer)), timeout)

const argsOf = (command: ChildProcess.Command): ReadonlyArray<string> => (command._tag === 'StandardCommand' ? command.args.map(word => String(word)) : [])

/** The real spawner, with every command it starts written down. */
const recording = (launched: Ref.Ref<ReadonlyArray<string>>) => (real: ChildProcessSpawner.ChildProcessSpawner['Service']) =>
  ChildProcessSpawner.make(command =>
    Effect.andThen(
      Ref.update(launched, all => [...all, argsOf(command).join(' ')]),
      real.spawn(command),
    ),
  )

const prompt = { parts: [{ _tag: 'Text' as const, text: 'judge this' }] }

const boot = (mode: RuntimeMode, use: (launched: Ref.Ref<ReadonlyArray<string>>) => Effect.Effect<void, unknown, Kernel>) =>
  Effect.gen(function* () {
    const dirs = yield* scratch
    const launched = yield* Ref.make<ReadonlyArray<string>>([])
    yield* session({ ...dirs, mode, spawner: recording(launched) }, use(launched))
  })

describe.concurrent('agent.run { isolation }', () => {
  live('the turn starts its CLI with the isolation switches, and the same thread without it does not', () =>
    boot('claude', launched =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const thread = yield* kernel.invoke(threadsCreate, { title: 'judge' })
        const judged = yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'claude-code', isolation: 'no-tools', message: prompt, wait: true })
        assert.strictEqual(judged.state, 'completed')
        const isolated = (yield* Ref.get(launched)).filter(line => line.includes('stream-json'))
        assert.isNotEmpty(isolated)
        assert.isTrue(isolated.every(line => line.includes('--safe-mode --tools') && !line.includes('--mcp-config')))
        yield* Ref.set(launched, [])
        const plain = yield* kernel.invoke(threadsCreate, { title: 'plain' })
        yield* kernel.invoke(agentRun, { threadId: plain.id, agent: 'claude-code', message: prompt, wait: true })
        assert.isFalse((yield* Ref.get(launched)).some(line => line.includes('--safe-mode')))
      }),
    ),
  )

  live('a CLI that cannot be isolated refuses the turn and starts nothing', () =>
    boot('pi', launched =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const thread = yield* kernel.invoke(threadsCreate, { title: 'refused' })
        const refused = yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'pi', isolation: 'workspace', message: prompt, wait: true })
        assert.strictEqual(refused.state, 'failed')
        assert.include((yield* kernel.invoke(runsGet, { runId: refused.runId })).reason, 'so this turn was not started')
        assert.isFalse((yield* Ref.get(launched)).some(line => line.includes('judge this')))
        const { messages } = yield* kernel.invoke(messagesList, { thread: thread.id, limit: 20 })
        assert.isFalse(messages.some(message => message.author.id === 'agent:pi'))
      }),
    ),
  )
})

describe("the environment an agent's CLI starts with", () => {
  live("names its thread and agent, so a notre command in its shell is that agent's", () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const environments = yield* Ref.make<ReadonlyArray<NonNullable<ChildProcess.CommandOptions['env']>>>([])
      const spawner = (real: ChildProcessSpawner.ChildProcessSpawner['Service']) =>
        ChildProcessSpawner.make(command =>
          Effect.andThen(
            command._tag === 'StandardCommand' && argsOf(command).join(' ').includes('stream-json')
              ? Ref.update(environments, all => [...all, command.options.env ?? {}])
              : Effect.void,
            real.spawn(command),
          ),
        )
      yield* session(
        { ...dirs, mode: 'claude', spawner },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const thread = yield* kernel.invoke(threadsCreate, { title: 'named' })
          yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'claude-code', message: prompt, wait: true })
          const seen = yield* Ref.get(environments)
          assert.isNotEmpty(seen)
          for (const environment of seen) {
            assert.strictEqual(environment['NOTRE_THREAD_ID'], thread.id)
            assert.strictEqual(environment['NOTRE_AGENT_ID'], 'agent:claude-code')
          }
        }),
      )
    }),
  )
})
