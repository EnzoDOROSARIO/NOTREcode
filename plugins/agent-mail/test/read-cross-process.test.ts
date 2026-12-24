import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentLoopPlugin, agentRun } from '@notrecode/agent-loop'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { contribute } from '@notrecode/kernel/contribution'
import { definePlugin, type Plugin } from '@notrecode/kernel/plugin'
import { modelsPlugin, scriptedModels } from '@notrecode/models'
import { modelsInvoke } from '@notrecode/models/contracts'
import { runsGet, runsLease, runsList, runsWatch } from '@notrecode/runs'
import { builtin, local } from '@notrecode/runtime'
import { HostLifetime } from '@notrecode/runtime-contracts/services'
import { ConfigProvider, Deferred, Effect, FileSystem, Layer, Path, Schema, Stream } from 'effect'
import { agentsMail, agentsRead, agentsSend } from '../src/index.ts'

const NoConfig = Schema.Struct({})

/**
 * A kernel of the whole built-in set (agent-mail included) plus a scripted model and the native loop, on `home`: the
 * events backend and the database are the ones `home` configures, so two kernels built this way share them and nothing
 * else.
 */
interface ProcessOptions {
  readonly lifetime?: typeof HostLifetime.Service
  readonly plugins?: ReadonlyArray<Plugin<never>>
}

const runtimeOn = (home: string, options: ProcessOptions = {}) =>
  local({
    project: null,
    pluginLoad: 'off',
    recoverRuns: options.lifetime?.recoverRuns ?? true,
    plugins: options.plugins ?? [],
    builtins: distribution => [
      ...distribution,
      builtin({
        id: 'models',
        description: 'Scripted models.',
        enabledByDefault: true,
        config: NoConfig,
        plugins: () => [modelsPlugin(), scriptedModels({ turns: [() => ({ text: ['noted: the mail is in my prompt'] })], repeat: true })],
      }),
      builtin({
        id: 'agent-loop',
        description: 'Native agent loop.',
        enabledByDefault: true,
        config: NoConfig,
        plugins: () => [
          agentLoopPlugin({
            defaultModel: 'scripted/default',
            agents: [{ id: 'beta', model: 'scripted/default', systemPrompt: 'BETA: answer every message.', tools: ['agents.send'] }],
          }),
        ],
      }),
    ],
  }).pipe(
    Layer.provide(
      Layer.mergeAll(
        NodeServices.layer,
        ConfigProvider.layer(ConfigProvider.fromEnv({ env: { NOTRECODE_HOME: home } })),
        Layer.succeed(HostLifetime, options.lifetime ?? {}),
      ),
    ),
  )

const on = <A, E>(home: string, use: Effect.Effect<A, E, Kernel>, options: ProcessOptions = {}) => use.pipe(Effect.provide(runtimeOn(home, options)))

/**
 * plans/17 AM2: a mail's `read` state is reported across processes. Two kernels share one home — separate databases
 * connections, separate in-memory state, the `events.backend: sqlite` a real installation runs with — and the sender's
 * kernel reports the mail read after the recipient's turn ran in the other one. Nothing but the home is shared, so the
 * live follow of the sender cannot be what settles it: `agents.read` settles from the step message's `promptThrough`
 * (`plugin.ts` `settle`), which a step in another kernel wrote. Removing `settle` leaves the mail `delivered` here.
 */
describe('agent mail read state across kernels on one home', () => {
  // Two kernels boot on one home (migrations, built-ins) and a scripted turn runs in the second: above the 2 s default,
  // and slower when the machine is loaded.
  it.live(
    'a mail one kernel posted is read once another kernel ran the recipient’s turn, and the sender reports it read',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-mail-read-' })
        yield* fs.makeDirectory(home, { recursive: true })
        yield* fs.writeFileString(path.join(home, 'config.json'), JSON.stringify({ events: { backend: 'sqlite', pollIntervalMs: 10 } }))
        yield* on(
          home,
          Effect.gen(function* () {
            const sender = yield* Kernel
            const sent = yield* sender.invoke(agentsSend, { to: 'agent:beta', body: 'the build is green', wake: false })
            assert.strictEqual(sent.state, 'delivered', 'only posted: no turn of the recipient has read it yet')
            assert.isNull(sent.readAt)
            const thread = sent.thread
            if (thread === null) return assert.fail('the mail was posted to the recipient’s mailbox thread')
            const recipient = yield* on(
              home,
              Effect.gen(function* () {
                const kernel = yield* Kernel
                return yield* kernel.invoke(agentRun, { threadId: thread, agent: 'beta', wait: true })
              }),
            )
            // The sender never ran that turn: what tells it the mail is read is the home the two kernels share.
            const listed = yield* sender.invoke(agentsRead, { box: 'out', limit: 10 })
            const row = listed.find(mail => mail.id === sent.id)
            if (row === undefined) return assert.fail('the sender’s outbox lists the mail it sent')
            assert.deepInclude(row, { state: 'read', runId: recipient.runId }, 'the recipient’s turn in the other kernel read it')
            const read = yield* sender.invoke(agentsMail, { id: sent.id })
            assert.strictEqual(read.state, 'read')
            assert.isNotNull(read.readAt, 'the read is durable, not a live event the sender happened to see')
            assert.isTrue((read.readAt ?? 0) >= (read.deliveredAt ?? 0), 'read follows delivered')
          }),
        )
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
    30_000,
  )
})

/**
 * 2026-12-24 01:06: a mail sent by a short command started the recipient's turn in the command's own process. The command
 * exited, the turn's CLI died with it, and the server drove the turn a second time.
 */
describe('a mail sent by a short command beside a live server', () => {
  it.live(
    'wakes the recipient on the server, once, and the turn outlives the command',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-mail-command-' })
        yield* fs.writeFileString(path.join(home, 'config.json'), JSON.stringify({ events: { backend: 'sqlite', pollIntervalMs: 10 } }))
        const reached = yield* Deferred.make<void>()
        const open = yield* Deferred.make<void>()
        // The same gate in both processes: whichever one drives the turn stops at its model call.
        const held = definePlugin({
          id: 'fixture.held-model',
          version: '1.0.0',
          setup: Effect.succeed([
            contribute(modelsInvoke).around({
              name: 'held',
              wrap: next => request => Stream.unwrap(Deferred.succeed(reached, undefined).pipe(Effect.andThen(Deferred.await(open)), Effect.as(next(request)))),
            }),
          ]),
        })
        yield* on(
          home,
          Effect.gen(function* () {
            const server = yield* Kernel
            const thread = yield* on(
              home,
              Effect.gen(function* () {
                const command = yield* Kernel
                const sent = yield* command.invoke(agentsSend, { to: 'agent:beta', body: 'the build is green' })
                yield* Deferred.await(reached).pipe(Effect.timeout('10 seconds'))

                return sent.thread
              }),
              { lifetime: { submitOnly: true, recoverRuns: false, takesRuns: false }, plugins: [held] },
            )
            if (thread === null) return assert.fail('the mail was posted to the recipient’s mailbox thread')
            const runs = yield* server.invoke(runsList, { kind: 'agent.turn', threadId: thread })
            assert.lengthOf(runs, 1, 'one turn was started for the mail')
            const runId = runs[0]?.runId ?? ''
            assert.strictEqual(runs[0]?.state, 'running', 'the turn is still running after the command ended')
            yield* Deferred.succeed(open, undefined)
            yield* server.stream(runsWatch, { runId }).pipe(
              Stream.filter(entry => entry.event._tag === 'Lifecycle' && entry.event.state === 'completed'),
              Stream.runHead,
              Effect.timeout('10 seconds'),
            )
            assert.strictEqual((yield* server.invoke(runsLease, { runId })).epoch, 1, 'claimed once')
            assert.strictEqual((yield* server.invoke(runsGet, { runId })).redrives, 0, 'never recovered')
          }),
          { lifetime: { takesRuns: true }, plugins: [held] },
        )
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
    // Two kernels of the whole built-in set boot on one home.
    30_000,
  )
})
