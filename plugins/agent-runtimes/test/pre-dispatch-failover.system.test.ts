import * as NodeCrypto from '@effect/platform-node/NodeCrypto'
import * as NodeServices from '@effect/platform-node/NodeServices'
import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { assert, describe, it } from '@effect/vitest'
import { agentRun } from '@notrecode/agent-loop'
import { fleetEnroll, fleetExec, FleetFailure, runWorker } from '@notrecode/fleet'
import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin, type Plugin } from '@notrecode/kernel/plugin'
import type { Runtime, RuntimeServices } from '@notrecode/runtime'
import { runsGet } from '@notrecode/runs'
import { messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Deferred, Effect, Fiber, FileSystem, Layer, Path, Ref, Stream, type Scope } from 'effect'
import { agentExternalAccount, agentExternalAccountFailed, ExternalAccountUnavailable } from '@notrecode/agent-runtime-contracts/accounts'
import { messagesOf, scratch, session, textOf, type RuntimeMode } from './harness.ts'
import { hostedTestFleetPlugin } from '@notrecode/fleet/testing'

/**
 * A worker runs the fake CLI on this machine through a real loopback WebSocket and a real snapshot, so a loaded machine
 * can spend seconds starting the worker and the child. The deadline bounds a hung run; it asserts nothing about speed.
 */
const deadline = 20_000

/** An account and the host its CLI profile lives on: a fleet worker id, or `local` for this machine. */
interface HostedAccount {
  readonly account: string
  readonly host: string
}

/** The profile one account's CLI runs in on the host that holds it, which the fake CLI prints and never writes. */
const profileAt = (host: string, account: string) => `/srv/notrecode/${host}/${account}`

/**
 * A stand-in ai-accounts whose accounts each live on a host: it leases the first account the turn does not exclude, with
 * that account's CLI profile, and records what it leased and every refusal it was asked to write. An account on an absent
 * worker is exactly the case a turn must not mistake for a refused login.
 */
const accountsOnHosts = (input: {
  readonly hosts: Ref.Ref<ReadonlyArray<HostedAccount>>
  readonly leases: Ref.Ref<ReadonlyArray<string>>
  readonly refused: Ref.Ref<ReadonlyArray<string>>
}) =>
  definePlugin({
    id: 'fixture-accounts-on-hosts',
    version: '1.0.0',
    operations: [agentExternalAccount, agentExternalAccountFailed],
    setup: Effect.succeed([
      contribute(agentExternalAccount).impl({
        name: 'hosts',
        run: request =>
          Effect.gen(function* () {
            const hosts = yield* Ref.get(input.hosts)
            const holder = hosts.find(entry => !request.exclude.includes(entry.account))
            if (holder === undefined)
              return yield* new ExternalAccountUnavailable({
                agent: request.agent,
                message: `no account left for this turn: every one of ${hosts.map(entry => entry.account).join(', ')} is excluded`,
                hint: 'Connect the worker holding one (`notre worker join <url> --token <token>`), or add an account on this machine (accounts.add).',
              })
            yield* Ref.update(input.leases, leased => [...leased, holder.account])

            return holder.host === 'local'
              ? { account: holder.account, environment: { CLAUDE_CONFIG_DIR: profileAt('here', holder.account) } }
              : { account: holder.account, environment: { CLAUDE_CONFIG_DIR: profileAt(holder.host, holder.account) }, host: holder.host }
          }),
      }),
      contribute(agentExternalAccountFailed).impl({
        name: 'refused',
        run: request =>
          Effect.as(
            Ref.update(input.refused, refused => [...refused, `${request.account}:${request.reason}`]),
            { retry: true },
          ),
      }),
    ]),
  })

/**
 * A `fleet.exec` that fails with no frame at all, as a worker that stopped answering mid-turn does: the turn may or may
 * not have started there, and nothing in this failure proves which.
 */
const lostAfterDispatch = definePlugin({
  id: 'fixture-lost-after-dispatch',
  version: '1.0.0',
  operations: [fleetExec],
  setup: Effect.succeed([
    contribute(fleetExec).impl({
      name: 'lost-after-dispatch',
      run: () =>
        Stream.fail(
          new FleetFailure({
            message: 'w1: the worker stopped answering mid-turn',
            hint: 'Check that the worker is connected (fleet.workers), then retry the turn.',
          }),
        ),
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

/**
 * One scratch installation whose runtimes face the fake CLI, hosting the fleet coordinator when `fleet` is set, plus the
 * account fixture: the same plugins a real boot loads, nothing stubbed in what this package owns.
 */
const boot = (
  options: {
    readonly mode: RuntimeMode
    readonly accounts: Plugin<RuntimeServices>
    readonly fleet?: boolean
    readonly runtimeOptions?: { readonly remoteTurnTimeoutMs?: number }
    readonly plugins?: ReadonlyArray<Plugin<RuntimeServices>>
  },
  use: (dirs: Scratch) => Effect.Effect<void, unknown, Kernel | Runtime | NodeServices.NodeServices>,
) =>
  Effect.gen(function* () {
    const dirs = yield* scratch
    yield* session(
      {
        ...dirs,
        mode: options.mode,
        runtimeOptions: options.runtimeOptions,
        plugins: [
          ...(options.fleet === true ? [withSpawner(hostedTestFleetPlugin({ listen: { host: '127.0.0.1', port: 0 } }), NodeServices.layer)] : []),
          ...(options.plugins ?? []),
          options.accounts,
        ],
      },
      use(dirs),
    )
  })

/** A real worker joined to this installation's coordinator as `w1`, interrupted by the case that started it. */
const joinWorker = (home: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const path = yield* Path.Path
    const enrollment = yield* kernel.invoke(fleetEnroll, {})
    const joined = yield* Deferred.make<void>()
    // Detached on purpose: the worker outlives this helper's scope and the test interrupts it once it is done.
    const fiber = yield* Effect.forkDetach(
      Effect.scoped(
        runWorker({
          url: enrollment.url,
          token: enrollment.token,
          workerId: 'w1',
          homeDirectory: path.join(home, 'worker'),
          onJoined: Deferred.succeed(joined, undefined),
        }),
      ).pipe(Effect.provide(platformLayer)),
    )
    yield* Deferred.await(joined).pipe(Effect.timeout('10 seconds'))

    return { workerHome: path.join(home, 'worker'), fiber }
  })

/** A workspace with a file in it: a snapshot has to carry the thread's content to the worker. */
const seedWorkspace = (workspace: string) => Effect.flatMap(FileSystem.FileSystem, fs => fs.writeFileString(`${workspace}/README.md`, '# fixture\n'))

/** One turn on a fresh thread, run to its end, with the run's detail. */
const turn = (text: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const thread = yield* kernel.invoke(threadsCreate, { title: 'pre-dispatch failover' })
    yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text }] })
    const started = yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'claude-code', wait: true })
    const detail = yield* kernel.invoke(runsGet, { runId: started.runId })

    return { threadId: thread.id, started, detail, messages: yield* messagesOf(thread.id) }
  })

describe.concurrent('a turn whose worker was never started retries on another account', () => {
  live(
    'the absent holder is excluded and the next account runs the turn, once and unchanged',
    () =>
      Effect.gen(function* () {
        const hosts = yield* Ref.make<ReadonlyArray<HostedAccount>>([
          { account: 'claude-gone', host: 'w-gone' },
          { account: 'claude-w1', host: 'w1' },
        ])
        const leases = yield* Ref.make<ReadonlyArray<string>>([])
        const refused = yield* Ref.make<ReadonlyArray<string>>([])
        yield* boot({ mode: 'claude', fleet: true, accounts: accountsOnHosts({ hosts, leases, refused }) }, dirs =>
          Effect.gen(function* () {
            const worker = yield* joinWorker(dirs.home)
            yield* seedWorkspace(dirs.workspace)
            yield* Effect.gen(function* () {
              const ran = yield* turn('read the readme')
              assert.strictEqual(ran.started.state, 'completed', ran.detail.reason ?? '')
              const text = textOf(ran.messages)
              // The survivor's profile ran the CLI; the absent holder's profile never started one.
              assert.include(text, `profile:${profileAt('w1', 'claude-w1')}`)
              assert.notInclude(text, profileAt('w-gone', 'claude-gone'))
              // One process on one input: the retry replaced the attempt instead of repeating a started turn.
              assert.strictEqual(text.split('prompt:read the readme').length - 1, 1)
              assert.deepInclude(ran.detail.output, { ranOn: 'w1' })
              // Two leases, in order, and no refusal written: a missing worker is not a refused account.
              assert.deepStrictEqual(yield* Ref.get(leases), ['claude-gone', 'claude-w1'])
              assert.deepStrictEqual(yield* Ref.get(refused), [])
            }).pipe(Effect.ensuring(Fiber.interrupt(worker.fiber)))
          }),
        )
      }),
    deadline,
  )

  live(
    'a turn with no account left fails naming the absent worker, and writes no refusal',
    () =>
      Effect.gen(function* () {
        const hosts = yield* Ref.make<ReadonlyArray<HostedAccount>>([{ account: 'claude-gone', host: 'w-gone' }])
        const leases = yield* Ref.make<ReadonlyArray<string>>([])
        const refused = yield* Ref.make<ReadonlyArray<string>>([])
        yield* boot({ mode: 'claude', fleet: true, accounts: accountsOnHosts({ hosts, leases, refused }) }, dirs =>
          Effect.gen(function* () {
            yield* seedWorkspace(dirs.workspace)
            const ran = yield* turn('read the readme')
            const reason = ran.detail.reason ?? ''
            assert.strictEqual(ran.started.state, 'failed')
            // The reason names the worker that holds the account, not a login the CLI never attempted.
            assert.include(reason, 'w-gone')
            assert.include(reason, 'never started')
            assert.notInclude(reason, 'not logged in')
            assert.notInclude(textOf(ran.messages), 'prompt:read the readme')
            assert.deepStrictEqual(yield* Ref.get(leases), ['claude-gone'])
            assert.deepStrictEqual(yield* Ref.get(refused), [])
          }),
        )
      }),
    deadline,
  )

  live(
    'a turn that started on the worker and timed out is not retried, even with another account to lease',
    () =>
      Effect.gen(function* () {
        const hosts = yield* Ref.make<ReadonlyArray<HostedAccount>>([
          { account: 'claude-w1', host: 'w1' },
          { account: 'claude-spare', host: 'w1' },
        ])
        const leases = yield* Ref.make<ReadonlyArray<string>>([])
        const refused = yield* Ref.make<ReadonlyArray<string>>([])
        yield* boot(
          { mode: 'hang', fleet: true, runtimeOptions: { remoteTurnTimeoutMs: 1_000 }, accounts: accountsOnHosts({ hosts, leases, refused }) },
          dirs =>
            Effect.gen(function* () {
              const worker = yield* joinWorker(dirs.home)
              yield* seedWorkspace(dirs.workspace)
              yield* Effect.gen(function* () {
                const ran = yield* turn('work forever')
                assert.strictEqual(ran.started.state, 'failed')
                assert.include(ran.detail.reason ?? '', 'timed out after 1s')
                // The CLI had started on w1: a second lease would have repeated a turn that already spent its side effects.
                assert.deepStrictEqual(yield* Ref.get(leases), ['claude-w1'])
                assert.deepStrictEqual(yield* Ref.get(refused), [])
              }).pipe(Effect.ensuring(Fiber.interrupt(worker.fiber)))
            }),
        )
      }),
    deadline,
  )

  live(
    'a fleet.exec that fails with no frame at all is a failure, not a retry',
    () =>
      Effect.gen(function* () {
        const hosts = yield* Ref.make<ReadonlyArray<HostedAccount>>([
          { account: 'claude-w1', host: 'w1' },
          { account: 'claude-spare', host: 'w1' },
        ])
        const leases = yield* Ref.make<ReadonlyArray<string>>([])
        const refused = yield* Ref.make<ReadonlyArray<string>>([])
        yield* boot({ mode: 'claude', plugins: [lostAfterDispatch], accounts: accountsOnHosts({ hosts, leases, refused }) }, dirs =>
          Effect.gen(function* () {
            yield* seedWorkspace(dirs.workspace)
            const ran = yield* turn('read the readme')
            assert.strictEqual(ran.started.state, 'failed')
            // Silence proves nothing about what started: only a positively classified refusal may retry.
            assert.include(ran.detail.reason ?? '', 'stopped answering mid-turn')
            assert.deepStrictEqual(yield* Ref.get(leases), ['claude-w1'])
            assert.deepStrictEqual(yield* Ref.get(refused), [])
          }),
        )
      }),
    deadline,
  )
})
