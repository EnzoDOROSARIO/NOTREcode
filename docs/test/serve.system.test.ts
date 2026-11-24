import { NodeServices } from '@effect/platform-node'
import { assert, describe, it } from '@effect/vitest'
import { Host } from '@maocode/host'
import { Deferred, Effect, Layer, Path, Stream } from 'effect'
import { FetchHttpClient, HttpClient } from 'effect/http'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

const platform = Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer)

const fetchPage = (url: string) =>
  Effect.gen(function* () {
    const response = yield* (yield* HttpClient.HttpClient).get(url)
    return { status: response.status, contentType: response.headers['content-type'], body: yield* response.text }
  }).pipe(Effect.orDie)

/** `node docs/src/serve.ts --port 0`, killed when the scope closes; the URL from the one line it prints once listening. */
const servingDocs = Effect.gen(function* () {
  const path = yield* Path.Path
  const host = yield* Host
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const script = path.join(import.meta.dirname, '..', 'src', 'serve.ts')
  const child = yield* spawner.spawn(ChildProcess.make(host.execPath, [script, '--port', '0'], { stdin: 'ignore' }))
  yield* Effect.addFinalizer(() => Effect.ignore(child.kill({ killSignal: 'SIGTERM' })))
  const url = yield* Deferred.make<string>()
  const reading = child.stdout.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.runForEach(line =>
      Effect.gen(function* () {
        const address = /docs: (http:\/\/\S+)/u.exec(line)?.[1]
        if (address !== undefined) yield* Deferred.succeed(url, address)
      }),
    ),
  )
  yield* Effect.forkScoped(reading)
  return yield* Effect.raceFirst(
    Deferred.await(url),
    child.exitCode.pipe(Effect.flatMap(code => Effect.fail(new Error(`docs/src/serve.ts exited with ${code} before printing a URL`)))),
  )
})

describe('pnpm run docs:serve', () => {
  // A real process on a real socket. A missing docs/dist is built first, which boots `mao` a few times: seconds.
  it.live(
    'serves the built site from a free port: index.html at /, its pages, 404 for anything else',
    () =>
      Effect.gen(function* () {
        const base = yield* servingDocs
        const index = yield* fetchPage(`${base}/`)
        assert.strictEqual(index.status, 200, `${base}/: ${index.body.slice(0, 200)}`)
        assert.strictEqual(index.contentType, 'text/html; charset=utf-8')
        assert.match(index.body, /<title>Overview · maocode<\/title>/u)
        const reference = yield* fetchPage(`${base}/reference-operations.html`)
        assert.strictEqual(reference.status, 200)
        assert.match(reference.body, /<title>Operations · maocode<\/title>/u)
        const missing = yield* fetchPage(`${base}/nope.html`)
        assert.strictEqual(missing.status, 404)
      }).pipe(Effect.scoped, Effect.provide(platform)),
    120_000,
  )
})
