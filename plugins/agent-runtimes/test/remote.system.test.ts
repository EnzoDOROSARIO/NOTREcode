import * as NodeCrypto from '@effect/platform-node/NodeCrypto'
import * as NodeServices from '@effect/platform-node/NodeServices'
import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { assert, describe, it } from '@effect/vitest'
import { agentInterrupt, agentRun } from '@maocode/agent-loop'
import { fleetEnroll, hostedFleetPlugin, runWorker } from '@maocode/fleet'
import { contribute, definePlugin, Kernel, type Plugin } from '@maocode/kernel'
import { usageReport } from '@maocode/observability'
import type { Runtime } from '@maocode/runtime'
import { runsGet, runsWatch } from '@maocode/runs'
import { messagesList, messagesSend, messagesWatch, threadsCreate } from '@maocode/threads/contracts'
import { Deferred, Effect, Fiber, FileSystem, Layer, Path, type Scope, Stream } from 'effect'
import { agentExternalAccount, vibeDefaultModel } from '../src/index.ts'
import { scratch, session, sessionMarkers, type RuntimeMode } from './harness.ts'

/**
 * A worker runs the fake CLI on this machine through a real loopback WebSocket and a real snapshot, so a loaded machine
 * can spend seconds starting the worker and the child. The deadline bounds a hung run; it asserts nothing about speed.
 */
const deadline = 20_000

/** The CLI profile the leased account names: a path on the worker, which the fake CLI only prints. */
const workerProfile = '/srv/maocode/w1/claude'

/** A stand-in ai-accounts: every turn leases an account whose CLI profile lives on worker `w1`. */
const accountOnWorker = definePlugin({
  id: 'test-account-on-worker',
  version: '1.0.0',
  operations: [agentExternalAccount],
  setup: Effect.succeed([
    contribute(agentExternalAccount).impl({
      name: 'account-on-worker',
      strength: 'normal',
      run: () => Effect.succeed({ account: 'claude-w1', environment: { CLAUDE_CONFIG_DIR: workerProfile, VIBE_HOME: workerProfile }, host: 'w1' }),
    }),
  ]),
})

/** Provides a plugin's setup services from the test entry point, as the real CLI does at boot. */
const withSpawner = <R>(plugin: Plugin<R>, services: Layer.Layer<R>): Plugin<never> =>
  definePlugin({
    id: plugin.id,
    version: plugin.version,
    operations: plugin.operations ?? [],
    setup: Effect.flatMap(Layer.build(services), context => Effect.provide(plugin.setup, context)),
  })

const platformLayer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layerDigest, NodeCrypto.layerSecureRandom, NodeSocket.layerWebSocketConstructor)

const live = (name: string, test: () => Effect.Effect<void, unknown, Scope.Scope | NodeServices.NodeServices>, timeout: number) =>
  it.live(name, () => Effect.scoped(test()).pipe(Effect.provide(platformLayer)), timeout)

type Scratch = Awaited<Effect.Success<typeof scratch>>
type SessionUse = (dirs: Scratch) => Effect.Effect<void, unknown, Kernel | Runtime | NodeServices.NodeServices>

/** A runtime that hosts the fleet coordinator, a leased account on `w1`, and a real worker joined to that coordinator. */
const withWorker = (mode: RuntimeMode, use: SessionUse, runtimeOptions?: { readonly remoteTurnTimeoutMs?: number }) =>
  Effect.gen(function* () {
    const dirs = yield* scratch
    yield* session(
      {
        ...dirs,
        mode,
        runtimeOptions,
        plugins: [withSpawner(hostedFleetPlugin({ listen: { host: '127.0.0.1', port: 0 } }), NodeServices.layer), accountOnWorker],
      },
      use(dirs),
    )
  })

const joinWorker = (home: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const path = yield* Path.Path
    const enrollment = yield* kernel.invoke(fleetEnroll, {})
    const joined = yield* Deferred.make<void>()
    const workerHome = path.join(home, 'worker')
    // Detached on purpose: the worker outlives this helper's scope and the test interrupts it once it is done.
    const fiber = yield* Effect.forkDetach(
      Effect.scoped(
        runWorker({
          url: enrollment.url,
          token: enrollment.token,
          workerId: 'w1',
          homeDirectory: workerHome,
          onJoined: Deferred.succeed(joined, undefined),
        }),
      ).pipe(Effect.provide(platformLayer)),
    )
    yield* Deferred.await(joined).pipe(Effect.timeout('10 seconds'))
    return { workerHome, fiber }
  })

describe.concurrent('turns on the worker that holds the account', () => {
  live(
    'the CLI runs in the worker snapshot with the leased profile, and the run records where it ran',
    () =>
      withWorker('claude', dirs =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const fs = yield* FileSystem.FileSystem
          const worker = yield* joinWorker(dirs.home)
          const workerHome = worker.workerHome
          // A workspace always has files; the fake CLI's snapshot must carry the thread's content to the worker.
          yield* fs.writeFileString(`${dirs.workspace}/README.md`, '# fixture\n')
          yield* Effect.gen(function* () {
            const thread = yield* kernel.invoke(threadsCreate, { title: 'remote turn' })
            yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'read the readme' }] })
            const started = yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'claude-code', wait: true })
            const detail = yield* kernel.invoke(runsGet, { runId: started.runId })
            assert.strictEqual(started.state, 'completed', detail.reason ?? '')
            const page = yield* kernel.invoke(messagesList, { thread: thread.id, limit: 200 })
            const text = page.messages
              .flatMap(message => message.parts)
              .flatMap(part => (part._tag === 'Text' ? [part.text] : []))
              .join('\n')
            // The CLI's cwd is the worker's materialized snapshot, not the coordinator's thread workspace.
            const realWorkerHome = yield* fs.realPath(workerHome)
            assert.include(text, `cwd:${realWorkerHome}/runs/`)
            assert.notInclude(text, `cwd:${dirs.workspace}`)
            // PWD names the same directory: a CLI that reads it instead of its own cwd must not start in the worker's own.
            assert.include(text, `pwd:${workerHome}/runs/`)
            assert.notInclude(text, `pwd:${dirs.workspace}`)
            // The lease named a profile the CLI on the worker reads; the environment carried it there.
            assert.include(text, `profile:${workerProfile}`)
            assert.deepInclude((yield* kernel.invoke(runsGet, { runId: started.runId })).output, { ranOn: 'w1' })
          }).pipe(Effect.ensuring(Fiber.interrupt(worker.fiber)))
        }),
      ),
    deadline,
  )

  live(
    'a remote turn edits files in the worker snapshot and the edits are visible in the local workspace',
    () =>
      withWorker('claude', dirs =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const fs = yield* FileSystem.FileSystem
          const worker = yield* joinWorker(dirs.home)
          yield* fs.writeFileString(`${dirs.workspace}/README.md`, '# fixture\n')
          yield* Effect.gen(function* () {
            const thread = yield* kernel.invoke(threadsCreate, { title: 'remote edit' })
            yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'edit-me' }] })
            const started = yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'claude-code', wait: true })
            const detail = yield* kernel.invoke(runsGet, { runId: started.runId })
            assert.strictEqual(started.state, 'completed', detail.reason ?? '')
            // The CLI ran in the worker's snapshot and wrote there: the file it created has to arrive here…
            const notes = yield* fs.readFileString(`${dirs.workspace}/NOTES.md`).pipe(Effect.orElseSucceed(() => '<the turn did not write NOTES.md back>'))
            assert.include(notes, 'edited on the worker')
            // …and its edit to a file this workspace already had has to arrive too, not just the new one.
            const readme = yield* fs.readFileString(`${dirs.workspace}/README.md`)
            assert.include(readme, 'appended on the worker')
          }).pipe(Effect.ensuring(Fiber.interrupt(worker.fiber)))
        }),
      ),
    deadline,
  )

  live(
    'agent.interrupt on a remote turn records the cancel and kills the worker process group',
    () =>
      withWorker('hang', dirs =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const path = yield* Path.Path
          const worker = yield* joinWorker(dirs.home)
          yield* FileSystem.FileSystem.pipe(Effect.flatMap(fs => fs.writeFileString(`${dirs.workspace}/README.md`, '# fixture\n')))
          yield* Effect.gen(function* () {
            const thread = yield* kernel.invoke(threadsCreate, { title: 'remote hang' })
            yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'work forever' }] })
            const started = yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'claude-code' })
            const working = yield* kernel.stream(messagesWatch, { thread: thread.id }).pipe(
              Stream.filter(event => event._tag === 'Delta' && event.message.parts.some(part => part._tag === 'Text' && part.text.includes('working'))),
              Stream.runHead,
              Effect.timeout('10 seconds'),
            )
            assert.isTrue(working._tag === 'Some', 'the worker streamed the CLI output before the interrupt')
            // The worker materialized the snapshot it ran the CLI in: a local turn would leave its runs directory empty.
            const runs = yield* FileSystem.FileSystem.pipe(Effect.flatMap(fs => fs.readDirectory(path.join(worker.workerHome, 'runs'))))
            assert.isAbove(runs.length, 0, 'the worker ran the turn in its own snapshot')
            yield* kernel.invoke(agentInterrupt, { runId: started.runId })
            const cancelled = yield* kernel.stream(runsWatch, { runId: started.runId }).pipe(
              Stream.filter(event => event.event._tag === 'Lifecycle' && event.event.state === 'cancelled'),
              Stream.runHead,
              Effect.timeout('10 seconds'),
            )
            assert.isTrue(cancelled._tag === 'Some', 'the run ends cancelled')
          }).pipe(Effect.ensuring(Fiber.interrupt(worker.fiber)))
        }),
      ),
    deadline,
  )

  live(
    'a remote turn past remoteTurnTimeoutMs fails as a timeout that names the setting, not sign-in',
    () =>
      withWorker(
        'hang',
        dirs =>
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const worker = yield* joinWorker(dirs.home)
            yield* FileSystem.FileSystem.pipe(Effect.flatMap(fs => fs.writeFileString(`${dirs.workspace}/README.md`, '# fixture\n')))
            yield* Effect.gen(function* () {
              const thread = yield* kernel.invoke(threadsCreate, { title: 'remote timeout' })
              yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'work forever' }] })
              const started = yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'claude-code', wait: true })
              assert.strictEqual(started.state, 'failed')
              const reason = (yield* kernel.invoke(runsGet, { runId: started.runId })).reason ?? ''
              // The worker killed the process group at its limit: the reason says so, and names the setting that raises it.
              assert.include(reason, 'timed out after 1s')
              assert.include(reason, 'remoteTurnTimeoutMs')
              assert.notInclude(reason, 'authenticated')
            }).pipe(Effect.ensuring(Fiber.interrupt(worker.fiber)))
          }),
        { remoteTurnTimeoutMs: 1_000 },
      ),
    deadline,
  )

  live(
    'a remote vibe turn keeps the session and usage its report names',
    () =>
      withWorker('vibe', dirs =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const worker = yield* joinWorker(dirs.home)
          yield* FileSystem.FileSystem.pipe(Effect.flatMap(fs => fs.writeFileString(`${dirs.workspace}/README.md`, '# fixture\n')))
          yield* Effect.gen(function* () {
            const thread = yield* kernel.invoke(threadsCreate, { title: 'remote vibe' })
            yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'read the readme' }] })
            const started = yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'vibe', wait: true })
            const detail = yield* kernel.invoke(runsGet, { runId: started.runId })
            assert.strictEqual(started.state, 'completed', detail.reason ?? '')
            const page = yield* kernel.invoke(messagesList, { thread: thread.id, limit: 200 })
            // The report wrote on the worker came back: the marker a follow-up turn resumes from, exactly as a local turn's.
            assert.deepStrictEqual(sessionMarkers(page.messages), ['vibe-sess-1'])
            assert.include(
              page.messages
                .flatMap(message => message.parts)
                .flatMap(part => (part._tag === 'Text' ? [part.text] : []))
                .join('\n'),
              `profile:${workerProfile}`,
            )
            // ...and the tokens it spent were recorded, so budgets count a worker turn too.
            const usage = yield* kernel.invoke(usageReport, { groupBy: 'model' })
            assert.deepInclude(
              usage.groups.find(entry => entry.key === vibeDefaultModel),
              {
                calls: 1,
                inputTokens: 100,
                cachedTokens: 10,
                outputTokens: 20,
                costMicros: 1200,
              },
            )
            assert.deepInclude(detail.output, { ranOn: 'w1' })
          }).pipe(Effect.ensuring(Fiber.interrupt(worker.fiber)))
        }),
      ),
    deadline,
  )
})
