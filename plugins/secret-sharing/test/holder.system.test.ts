import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { startInstallation } from '@notrecode/federation/node'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { layerEnvSecrets } from '@notrecode/runtime-contracts/secrets'
import { Cause, ConfigProvider, Deferred, Effect, FileSystem, Layer, Path, Queue, Ref, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { secretsKeys, secretsRequest, secretsStop } from '../src/contracts.ts'
import { makeSecretSharingPlugin } from '../src/index.ts'
import { makeCertificate, spellings, startTestService } from './fixtures/test-service.ts'

/**
 * The whole way an agent uses a key: the plugin's operations as an agent, the holder in a process of its own, an HTTPS
 * service on this machine. The key is invented. Everything an agent could read along the way is kept and searched.
 */

const invented = 'inv/ented+key&"7f3a9c<1b2d'
const agent: Invocation = { participant: { id: 'claude', kind: 'agent' }, scope: { thread: 'thread-7' }, correlationId: 'corr-claude' }

const onNode = <A, E, R>(effect: Effect.Effect<A, E, R>) => effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer))

/** What the system shows about a running process: the key must not be in it. */
const processLine = (pid: number) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const proc = `/proc/${String(pid)}`
    if (yield* fs.exists(proc)) return `${yield* fs.readFileString(`${proc}/cmdline`)} ${yield* fs.readFileString(`${proc}/environ`)}`
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner

    return yield* spawner.string(ChildProcess.make('/bin/ps', ['-Eww', '-o', 'command=', '-p', String(pid)]))
  })

const start = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'nkh-' })
  const certificate = yield* makeCertificate(root)
  const service = yield* startTestService(certificate)
  const folder = path.join(root, 'state')
  const socket = path.join(root, 'holder.sock')
  const main = yield* path.fromFileUrl(new URL('../src/holder/holder-main.ts', import.meta.url))
  /** All an agent could read: each entry says where it came from. */
  const seen = yield* Ref.make<ReadonlyArray<readonly [string, string]>>([])
  const see = (where: string, text: string) => Ref.update(seen, all => [...all, [where, text] as const])
  const command = (args: ReadonlyArray<string>, stdin?: Stream.Stream<Uint8Array>) =>
    ChildProcess.make('node', [main, ...args, '--state', folder], {
      env: { NODE_EXTRA_CA_CERTS: certificate.certFile, HOLDER_TEST: 'marker-of-this-test' },
      extendEnv: true,
      ...(stdin === undefined ? {} : { stdin }),
    })

  const admin = (name: string) =>
    Effect.gen(function* () {
      const child = yield* spawner.spawn(command([name]))
      yield* see(`${name} output`, yield* child.all.pipe(Stream.decodeText(), Stream.mkString))
      assert.strictEqual(yield* child.exitCode, 0)
    })

  const add = Effect.gen(function* () {
    const input = yield* Queue.unbounded<Uint8Array, Cause.Done>()
    const grant = ['--name', 'TOKEN', '--origin', service.origin, '--method', 'GET', '--path', '/v1/*']
    const child = yield* spawner.spawn(command(['add', ...grant], Stream.fromQueue(input)))
    yield* Queue.offer(input, new TextEncoder().encode(`${invented}\n`))
    // It reads until the input ends, so here it is alive with the key already sent to it.
    const line = yield* processLine(child.pid)
    assert.include(line, 'TOKEN')
    assert.include(line, 'marker-of-this-test')
    yield* see('process list while a key is added', line)
    yield* Queue.end(input)
    yield* see('add output', yield* child.all.pipe(Stream.decodeText(), Stream.mkString))
    assert.strictEqual(yield* child.exitCode, 0)
  })

  /** A running holder, stopped when its scope closes, and who may ask on its socket. */
  const serve = Effect.fnUntraced(function* (...extra: ReadonlyArray<string>) {
    const ready = yield* Deferred.make<void>()
    const child = yield* spawner.spawn(command(['serve', '--socket', socket, ...extra]))
    yield* child.all.pipe(
      Stream.decodeText(),
      Stream.runForEach(text =>
        Effect.andThen(see('holder output', text), text.includes('key holder ready') ? Deferred.succeed(ready, undefined) : Effect.void),
      ),
      Effect.forkScoped,
    )
    yield* Effect.raceFirst(Deferred.await(ready), Effect.andThen(child.exitCode, Effect.die('the holder ended before it was ready')))
    const line = yield* processLine(child.pid)
    assert.include(line, 'marker-of-this-test')
    yield* see('process list while the holder runs', line)

    return (yield* fs.stat(socket)).mode & 0o777
  })

  const plugin = makeSecretSharingPlugin({ keyHolder: socket })
  const secrets = layerEnvSecrets().pipe(Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} }))))
  const databasePath = path.join(root, 'agent.sqlite')
  const { kernel } = yield* startInstallation({
    databasePath,
    plugins: [definePlugin({ id: plugin.id, version: plugin.version, operations: plugin.operations ?? [], setup: plugin.setup.pipe(Effect.provide(secrets)) })],
  })
  const ask = (url: string) =>
    kernel.invoke(secretsRequest, { key: 'TOKEN', method: 'GET', url }).pipe(
      withInvocation(agent),
      Effect.tap(answer => see(`answer of ${url}`, JSON.stringify(answer))),
      Effect.tapCause(cause => see(`error of ${url}`, `${JSON.stringify(cause)} ${Cause.pretty(cause)}`)),
    )
  const overview = kernel.invoke(secretsKeys, {}).pipe(
    withInvocation(agent),
    Effect.tap(answer => see('key overview', JSON.stringify(answer))),
  )
  const stop = kernel.invoke(secretsStop, {}).pipe(withInvocation(agent))

  /** Every file an agent could open: all but the holder's key file, which its own OS user keeps closed. */
  const files = Effect.gen(function* () {
    const names = (yield* fs.readDirectory(root, { recursive: true })).filter(name => name !== path.join('state', 'keys.json'))
    yield* Effect.forEach(names, name =>
      Effect.gen(function* () {
        const file = path.join(root, name)
        if ((yield* fs.stat(file)).type === 'File') yield* see(name, new TextDecoder('latin1').decode(yield* fs.readFile(file)))
      }),
    )
  })

  return { service, admin, add, serve, ask, overview, stop, files, seen: Ref.get(seen) }
})

const reasonOf = (error: { readonly _tag: string; readonly reason?: unknown }) => (error._tag === 'KeyRequestRefused' ? error.reason : error._tag)

describe('an agent uses a key it never sees', () => {
  it.live(
    'gets the answer, finds the key nowhere, is refused elsewhere, and a stop holds across a restart',
    () =>
      onNode(
        Effect.gen(function* () {
          const scene = yield* start
          const { ask, service } = scene
          yield* scene.add

          yield* Effect.scoped(
            Effect.gen(function* () {
              assert.strictEqual(yield* scene.serve(), 0o600)
              const answer = yield* ask(`${service.origin}/v1/echo`)
              assert.strictEqual(answer.status, 200)
              assert.include(answer.body, '"hello":"agent"')
              assert.strictEqual(service.received[0]?.authorization, `Bearer ${invented}`)

              yield* ask(`${service.origin}/v1/spellings`)
              yield* ask(`${service.origin}/v1/denied`)
              assert.strictEqual(reasonOf(yield* Effect.flip(ask(`${service.origin}/v1/redirect`))), 'redirect')
              assert.strictEqual(reasonOf(yield* Effect.flip(ask(`${service.origin}/v1/broken`))), 'unreachable')
              const reached = service.received.length

              assert.strictEqual(reasonOf(yield* Effect.flip(ask('https://elsewhere.test/v1/echo'))), 'not-allowed')
              assert.lengthOf(service.received, reached)
              const { keys, uses } = yield* scene.overview
              assert.deepStrictEqual(
                keys.map(key => [key.name, key.grant.origin]),
                [['TOKEN', service.origin]],
              )
              assert.deepInclude(uses[0], {
                key: 'TOKEN',
                run: 'claude in thread-7',
                host: 'elsewhere.test',
                path: '/v1/echo',
                outcome: 'refused',
                reason: 'not-allowed',
              })

              yield* scene.stop
              assert.strictEqual(reasonOf(yield* Effect.flip(ask(`${service.origin}/v1/echo`))), 'stopped')
            }),
          )
          const reached = service.received.length
          assert.strictEqual(reasonOf(yield* Effect.flip(ask(`${service.origin}/v1/echo`))), 'holder-missing')

          assert.strictEqual(yield* scene.serve('--shared'), 0o666)
          assert.strictEqual(reasonOf(yield* Effect.flip(ask(`${service.origin}/v1/echo`))), 'stopped')
          assert.lengthOf(service.received, reached)
          yield* scene.admin('resume')
          assert.strictEqual((yield* ask(`${service.origin}/v1/echo`)).status, 200)

          yield* scene.files
          const seen = yield* scene.seen
          assert.isAbove(seen.length, 15)
          const leaks = seen.flatMap(([where, text]) =>
            spellings(invented)
              .filter(spelling => text.includes(spelling))
              .map(() => where),
          )
          assert.deepStrictEqual(leaks, [])
        }),
      ),
    // Four Node starts and one certificate.
    40_000,
  )
})
