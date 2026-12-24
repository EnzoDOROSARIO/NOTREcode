import { assert, describe, it } from '@effect/vitest'
import { Context, Deferred, Duration, Effect, FileSystem, Layer, Option, Path } from 'effect'
import { FetchHttpClient, HttpClient } from 'effect/http'
import { Runtime, server } from '../src/index.ts'
import { environment, platform, scratch } from './harness.ts'

const booted = (options: { readonly host: string; readonly port?: number; readonly ask?: Effect.Effect<void>; readonly dist?: string }) =>
  Effect.gen(function* () {
    const dirs = yield* scratch
    yield* dirs.writeJson(dirs.installationFile, {
      server: { port: 0, tokens: [{ token: 'secret:OWNER', participant: { id: 'owner', kind: 'human' } }] },
    })
    const context = yield* Layer.build(
      server({
        project: dirs.project,
        pluginLoad: 'off',
        server: {
          host: options.host,
          port: options.port,
          handoff: options.ask === undefined ? undefined : { ask: options.ask, within: Duration.seconds(5) },
        },
      }).pipe(
        Layer.provide(
          environment({
            NOTRECODE_HOME: dirs.home,
            NOTRECODE_SECRET_OWNER: 'owner-token-7d2a',
            ...(options.dist === undefined ? {} : { NOTRECODE_WEB_DIST: options.dist }),
          }),
        ),
      ),
    )

    return Context.get(context, Runtime)
  })

/**
 * A successor that binds another host than the server it replaces (the pair screen's Wi-Fi press moves a loopback serve
 * to the LAN): macOS lets a wildcard or other-family bind share the port with the old listener, so a handoff that asks
 * only on EADDRINUSE never asked, and both servers kept serving.
 */
describe('a takeover on another host', () => {
  it.live(
    'asks the server it replaces to let go even when its own bind did not collide',
    () =>
      Effect.gen(function* () {
        const previous = yield* booted({ host: '127.0.0.1' })
        const port = Number(new URL(Option.getOrThrow(yield* previous.address).url).port)
        const asked = yield* Deferred.make<void>()
        yield* booted({ host: '::1', port, ask: Deferred.succeed(asked, undefined).pipe(Effect.andThen(previous.release)) })
        assert.isTrue(yield* Deferred.isDone(asked), 'the successor never asked the old server to let go, so both kept serving')
      }).pipe(Effect.scoped, Effect.provide(platform)),
    // It boots the server profile twice.
    40_000,
  )
})

/** The old server answers until it is asked for the port, so whatever the page still costs after that is a visitor's wait. */
describe('a takeover and its page', () => {
  it.live(
    'reads the page before it asks for the port',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dist = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-takeover-dist-' })
        const chunk = path.join(dist, 'assets', 'chunk-Ab12.js')
        yield* fs.makeDirectory(path.dirname(chunk))
        yield* fs.writeFileString(path.join(dist, 'index.html'), '<!doctype html>')
        yield* fs.writeFileString(chunk, 'read before the ask')
        // A hashed name is read once, so other bytes under it from the ask on only show when it was read.
        const ask = fs.writeFileString(chunk, 'read after the ask').pipe(Effect.orDie)
        const next = yield* booted({ host: '127.0.0.1', ask, dist })
        const served = Option.getOrThrow(yield* next.address)
        const response = yield* HttpClient.get(`${served.url}/assets/chunk-Ab12.js`)
        assert.strictEqual(yield* response.text, 'read before the ask')
      }).pipe(Effect.scoped, Effect.provide([platform, FetchHttpClient.layer])),
    // It boots the server profile.
    40_000,
  )

  it.live(
    'takes the port over with a page it cannot read',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dist = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-takeover-dist-' })
        yield* fs.symlink(path.join(dist, 'gone'), path.join(dist, 'index.html'))
        const asked = yield* Deferred.make<void>()
        const next = yield* booted({ host: '127.0.0.1', ask: Effect.asVoid(Deferred.succeed(asked, undefined)), dist })
        assert.isTrue(yield* Deferred.isDone(asked), 'the page it could not read kept it from asking for the port')
        const served = Option.getOrThrow(yield* next.address)
        const response = yield* HttpClient.get(served.url)
        assert.strictEqual(response.status, 500, 'the page says what is wrong with it, from the new server')
      }).pipe(Effect.scoped, Effect.provide([platform, FetchHttpClient.layer])),
    // It boots the server profile.
    40_000,
  )
})
