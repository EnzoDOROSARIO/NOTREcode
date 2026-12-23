import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Deferred, Effect, FileSystem, Layer, Option, Path, Ref, type Scope } from 'effect'
import { Digest, SecureRandom, Signature } from 'effect/crypto'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { FetchHttpClient, HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { type CacheContext, runTask } from '../cache.ts'
import { type Store, type TrustedKeys, Stores } from '../store.ts'
import type { Task } from '../tasks.ts'
import { CacheUrls } from '../urls.ts'

const { generateSigner, signerFromSeed } = Stores

/**
 * The fleet reads from whichever coordinator answers, so a machine configured with a list keeps working when the host it
 * used to point at is gone. Two real in-process `/v8/artifacts` servers and one endpoint nothing listens on prove it as a
 * client would meet it: a pass earned while the first endpoint is down is read back from the second, and a write lands on
 * every endpoint at once.
 *
 * The wire fixture is the bundle lane's own: the R2 Worker's GET/PUT route over objects in a `Ref`, not a mock of the
 * client. The endpoint that is down is a loopback port nothing listens on, which is what a machine whose coordinator
 * moved actually has.
 */
const layer = Layer.mergeAll(
  NodeServices.layer,
  FetchHttpClient.layer,
  Digest.layerWebCrypto,
  Signature.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto)),
)

/** Nothing listens on loopback port 1: a connection refused, the way a coordinator host that is gone answers. */
const down = 'http://127.0.0.1:1'

const sh = (cwd: string, args: ReadonlyArray<string>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(ChildProcess.make('git', [...args], { cwd, stdin: 'ignore' }))
      return yield* handle.exitCode
    }),
  )

/** A throwaway checkout, the way `audit.test.ts` builds one: a key is a function of the tree and git is what reads it. */
const checkout = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped()
  yield* fs.writeFileString(path.join(root, 'package.json'), '{}\n')
  yield* sh(root, ['init', '-q'])
  yield* sh(root, ['add', '.'])
  yield* sh(root, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init'])

  return root
})

/** One endpoint: the R2 wire, with what a writer sent kept where a case can read it back. */
const wire = (input: { readonly token: string; readonly slow?: boolean }) =>
  Effect.gen(function* () {
    const objects = yield* Ref.make(new Map<string, string>())
    const answers = yield* Ref.make(0)
    const release = yield* Deferred.make<void>()
    const context = yield* Layer.build(NodeHttpServer.layerTest)
    const url = yield* Effect.gen(function* () {
      yield* HttpServer.serveEffect(
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest
          const key = new URL(request.url, 'http://cache.local').pathname.replace('/v8/artifacts/', '')
          if (request.headers['authorization'] !== `Bearer ${input.token}`) return HttpServerResponse.text('{"error":"unauthorized"}', { status: 401 })
          // An endpoint that answers only once the case releases it, after the read is done: a client without its own
          // bound would wait here for good. `answers` counts the replies it sent, so 0 at the read proves it was not awaited.
          if (input.slow === true) {
            yield* Deferred.await(release)
            yield* Ref.update(answers, seen => seen + 1)
            return HttpServerResponse.text('{"error":"slow"}', { status: 503 })
          }
          if (request.method === 'GET') {
            const stored = (yield* Ref.get(objects)).get(key)
            return stored === undefined ? HttpServerResponse.text('{"error":"missing"}', { status: 404 }) : HttpServerResponse.text(stored)
          }
          if (request.method === 'PUT') {
            const body = new TextDecoder().decode(yield* request.arrayBuffer)
            yield* Ref.update(objects, seen => new Map(seen).set(key, body))
            return HttpServerResponse.text(JSON.stringify({ key }))
          }

          return HttpServerResponse.text('{"error":"method"}', { status: 405 })
        }),
      )
      return yield* HttpServer.addressFormattedWith(address => Effect.succeed(address))
    }).pipe(Effect.provideContext(context))

    return { url, objects, answers, release }
  })

/** The command appends to a file *outside* the tree: a pass is only stored when the tree did not move while it ran. */
const taskAt = (marker: string): Task => ({ name: 'read-any probe', command: ['sh', '-c', `printf ran >> '${marker}'`], roots: ['.'], env: [] })

const context = (input: {
  readonly cwd: string
  readonly directory: string
  readonly remote: ReadonlyArray<Store>
  readonly signer: CacheContext['signer']
  readonly trusted: TrustedKeys
}): CacheContext => ({
  cwd: input.cwd,
  stores: [Stores.localStore(input.directory), ...input.remote],
  trust: 'signed',
  trusted: input.trusted,
  signer: input.signer,
  environment: {},
  read: true,
})

/** A signing machine, a fresh local store per run and one probe task both runs of a case key identically. */
const machine = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const pair = yield* generateSigner()

  return {
    signer: signerFromSeed({ name: 'read-any', seed: pair.seed }),
    trusted: { keys: [{ name: 'read-any', publicKey: pair.publicKey }] } satisfies TrustedKeys,
    /** A fresh local store, so a read never comes from the writer's own directory. */
    directory: fs.makeTempDirectoryScoped(),
    /** One task per case: its argv names the marker, so a different marker would be a different key and never hit. */
    probe: Effect.gen(function* () {
      const marker = path.join(yield* fs.makeTempDirectoryScoped(), 'ran.log')

      return { marker, task: taskAt(marker) }
    }),
  }
})

const readFromLaterEndpoint = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const root = yield* checkout
  const parts = yield* machine
  const { marker, task } = yield* parts.probe
  const shared = yield* wire({ token: 't' })
  // This machine earns the pass: it writes to its local store and to the endpoint that is up.
  const firstRun = yield* runTask({
    task,
    context: context({
      cwd: root,
      directory: yield* parts.directory,
      remote: CacheUrls.remoteStores({ urls: [shared.url], token: 't', team: 'notrecode', canWrite: true }),
      signer: parts.signer,
      trusted: parts.trusted,
    }),
  })
  assert.strictEqual(firstRun.hit, undefined)
  assert.strictEqual(firstRun.ok, true)
  assert.strictEqual((yield* Ref.get(shared.objects)).size, 1, 'the earned pass reached the endpoint')
  assert.strictEqual(yield* fs.readFileString(marker), 'ran')

  // A fresh local store and a list whose first endpoint is gone: the pass still comes back.
  const secondDirectory = yield* parts.directory
  const secondRun = yield* runTask({
    task,
    context: context({
      cwd: root,
      directory: secondDirectory,
      remote: CacheUrls.remoteStores({ urls: [down, shared.url], token: 't', team: 'notrecode', canWrite: true }),
      signer: parts.signer,
      trusted: parts.trusted,
    }),
  })
  assert.strictEqual(secondRun.hit, `http:${shared.url}`, 'the pass came from the endpoint that answered')
  assert.strictEqual(secondRun.key, firstRun.key, 'both runs key the same inputs')
  assert.strictEqual(yield* fs.readFileString(marker), 'ran', 'the task did not run again: the pass was read')
  const copied = yield* Stores.localStore(secondDirectory).get(secondRun.key)
  assert.isTrue(Option.isSome(copied), 'a remote hit is copied into the local store')
})

const writeToEveryEndpoint = Effect.gen(function* () {
  const root = yield* checkout
  const parts = yield* machine
  const { task } = yield* parts.probe
  const a = yield* wire({ token: 't' })
  const b = yield* wire({ token: 't' })
  const run = yield* runTask({
    task,
    context: context({
      cwd: root,
      directory: yield* parts.directory,
      remote: CacheUrls.remoteStores({ urls: [down, a.url, b.url], token: 't', team: 'notrecode', canWrite: true }),
      signer: parts.signer,
      trusted: parts.trusted,
    }),
  })
  assert.strictEqual(run.ok, true)
  assert.strictEqual((yield* Ref.get(a.objects)).size, 1, 'the first live endpoint holds it')
  assert.strictEqual((yield* Ref.get(b.objects)).size, 1, 'the second live endpoint holds it too')
})

const boundedEndpoints = Effect.gen(function* () {
  const root = yield* checkout
  const parts = yield* machine
  const { task } = yield* parts.probe
  const slow = yield* wire({ token: 't', slow: true })
  const good = yield* wire({ token: 't' })
  yield* runTask({
    task,
    context: context({
      cwd: root,
      directory: yield* parts.directory,
      remote: CacheUrls.remoteStores({ urls: [good.url], token: 't', team: 'notrecode', canWrite: true }),
      signer: parts.signer,
      trusted: parts.trusted,
    }),
  })
  const read = yield* runTask({
    task,
    context: context({
      cwd: root,
      directory: yield* parts.directory,
      // The first endpoint answers only after the read; its own 150 ms bound is what lets the second one be read.
      remote: CacheUrls.remoteStores({ urls: [slow.url, good.url], token: 't', team: 'notrecode', canWrite: true, readTimeoutMs: 150 }),
      signer: parts.signer,
      trusted: parts.trusted,
    }),
  })
  assert.strictEqual(read.hit, `http:${good.url}`, 'the endpoint that answers is the one that is read')
  assert.strictEqual(
    yield* Ref.get(slow.answers),
    0,
    'the client gave up on the slow endpoint before it answered: the first answer in list order is not awaited past its bound',
  )
  yield* Deferred.succeed(slow.release, undefined)
})

const provide = <A, E>(effect: Effect.Effect<A, E, Layer.Success<typeof layer> | Scope.Scope>) => Effect.scoped(effect).pipe(Effect.provide(layer))

describe('a cache client configured with a list of endpoints', () => {
  it.live('reads a signed pass from a later endpoint while the first one is down, and copies it locally', () => provide(readFromLaterEndpoint), 60_000)

  it.live('writes every pass to every endpoint, so a moved coordinator still holds it', () => provide(writeToEveryEndpoint), 60_000)

  it.live('bounds one slow endpoint with its own timeout and still answers from the other', () => provide(boundedEndpoints), 60_000)
})
