/* oxlint-disable maocode/no-wall-clock-in-tests -- poc/ is evidence, not product code: this spike is throwaway measurement code, and the rules it breaks police product boundaries (typed external payloads, injected services, no argv passthrough) that a proof of concept deliberately does not have yet. */
import * as NodeServices from '@effect/platform-node/NodeServices'
import { FetchHttpClient, HttpClient, HttpClientRequest } from 'effect/http'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { assert, beforeAll, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Option, Path, Stream } from 'effect'
import { openThreadBrowser, StaleRef } from '../src/browser.ts'

/**
 * The plugin shape against a served maocode page: two threads own two browsers, a command names a role and a name, a
 * ref that outlived its navigation is refused, and a thread that ends takes its browser with it.
 *
 * The server runs on an ephemeral port and a fresh scratch home under the run's temporary directory, so a run never
 * touches a live installation and never fights another checkout for a port or a home; the page is whatever
 * `apps/web/dist` holds, which `node apps/web/src/build.ts` produces in a checkout.
 */

/**
 * `mao serve` answers 503 while `apps/web/dist` is missing, which every assertion here reads as "the page". The dist is
 * gitignored, so it is built once when absent (3–5 s, Vite) instead of depending on a developer's copy: the same guard
 * `packages/runtime/test/web-serve.test.ts` carries, and the reason this file failed on a checkout that never ran it.
 */
beforeAll(
  () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const repositoryRoot = path.resolve(yield* path.fromFileUrl(new URL('.', import.meta.url)), '..', '..', '..')
          if (yield* fs.exists(path.join(repositoryRoot, 'apps/web/dist/index.html'))) return
          const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
          const child = yield* spawner.spawn(ChildProcess.make('node', ['apps/web/src/build.ts'], { cwd: repositoryRoot, extendEnv: true }))
          const [stderr, exitCode] = yield* Effect.all([Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode], { concurrency: 'unbounded' })
          assert.strictEqual(exitCode, 0, `node apps/web/src/build.ts built the served UI: ${stderr}`)
        }).pipe(Effect.provide(NodeServices.layer)),
      ),
    ),
  180_000,
)

const waitForServer = (url: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    for (let attempt = 0; attempt < 240; attempt += 1) {
      const response = yield* client.execute(HttpClientRequest.get(url)).pipe(Effect.catch(() => Effect.succeed(undefined)))
      if (response !== undefined && response.status === 200) return
      yield* Effect.sleep('250 millis')
    }
    return yield* Effect.die(new Error(`mao serve did not answer on ${url}`))
  }).pipe(Effect.provide(FetchHttpClient.layer))

/** The address `mao serve --port 0` prints: the run knows the port it drives and the process it stops. */
const printedUrl = (handle: ChildProcessSpawner.ChildProcessHandle) =>
  handle.stdout.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.filter(line => /^http:\/\/127\.0\.0\.1:\d+$/u.test(line)),
    Stream.runHead,
    Effect.timeout('60 seconds'),
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.fail(new Error('`mao serve` printed no url')),
        onSome: url => Effect.succeed(url),
      }),
    ),
  )

const withServer = <A, E, R>(use: (url: string) => Effect.Effect<A, E, R>) =>
  Effect.acquireRelease(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const repositoryRoot = path.resolve(yield* path.fromFileUrl(new URL('.', import.meta.url)), '..', '..', '..')
      // A fixed `/tmp/...` home ignored TMPDIR and outlived every run: a full /tmp or a lock another run left in it made
      // `mao serve` refuse to start, so this run's home is its own and goes with the scope.
      const home = yield* fs.makeTempDirectoryScoped({ prefix: 'e-browser-test-home-' })
      const handle = yield* spawner.spawn(
        ChildProcess.make('node', ['apps/cli/src/main.ts', 'serve', '--port', '0'], {
          cwd: repositoryRoot,
          env: { MAOCODE_HOME: home },
          extendEnv: true,
          stdin: 'ignore',
          stdout: 'pipe',
          stderr: 'ignore',
          forceKillAfter: '2 seconds',
        }),
      )
      const url = yield* printedUrl(handle)
      yield* waitForServer(url)
      return { handle, url }
    }),
    served =>
      Effect.gen(function* () {
        yield* served.handle.kill({ killSignal: 'SIGTERM' }).pipe(Effect.ignore)
        yield* served.handle.exitCode.pipe(Effect.timeout('10 seconds'), Effect.ignore)
      }),
  ).pipe(Effect.flatMap(served => use(served.url)))
/**
 * `ps -p <pid> -o pid=` lists a live process and prints nothing for one that exited. The earlier probe was `/proc/<pid>`,
 * which is Linux's alone: on macOS it answered "gone" for every pid, so the leak assertions below could not fail there.
 */
const alive = (pid: number) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const listed = yield* spawner.string(ChildProcess.make('ps', ['-p', String(pid), '-o', 'pid='], { stdin: 'ignore' })).pipe(Effect.orElseSucceed(() => ''))
    return listed.trim() !== ''
  })

const firstButton = Effect.fn('firstButton')(function* (refs: ReadonlyArray<{ ref: string; role: string }>) {
  const button = refs.find(ref => ref.role === 'button')
  if (button === undefined) return yield* Effect.die(new Error('the page has no button to name'))
  return button
})

describe('per-thread agent browser', () => {
  it.effect(
    'the liveness probe names a running process and nothing for one that exited',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
          const child = yield* spawner.spawn(ChildProcess.make('/bin/sleep', ['30'], { stdin: 'ignore' }))
          assert.isTrue(yield* alive(Number(child.pid)), 'a running child is listed')
          yield* child.kill({ killSignal: 'SIGKILL' }).pipe(Effect.ignore)
          yield* child.exitCode.pipe(Effect.ignore)
          assert.isFalse(yield* alive(Number(child.pid)), 'a child that exited is gone')
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    { timeout: 30_000 },
  )

  it.effect(
    'one browser per thread, closed with the thread',
    () =>
      Effect.scoped(
        withServer(url =>
          Effect.gen(function* () {
            const first = yield* Effect.scoped(
              Effect.gen(function* () {
                const browser = yield* openThreadBrowser('thread-a')
                yield* browser.open({ url, allowedOrigins: [new URL(url).origin] })
                const snapshot = yield* browser.snapshot
                assert.isAbove(snapshot.nodes, 3, 'the ARIA tree has the page in it')
                assert.isAbove(snapshot.domBytes, 1000, 'the DOM was read')
                const acted = yield* browser.act({ command: 'click', ref: (yield* firstButton(snapshot.refs)).ref })
                assert.include(acted.target, 'button', 'the command resolved through a role')
                const screenshot = yield* browser.screenshot
                assert.isAbove(screenshot.byteLength, 1000, 'the screenshot is a png, not an empty file')
                return { pid: browser.pid, snapshot }
              }),
            )
            assert.isFalse(yield* alive(first.pid), `thread-a left a browser behind (pid ${first.pid})`)

            const secondPid = yield* Effect.scoped(
              Effect.gen(function* () {
                const browser = yield* openThreadBrowser('thread-b')
                yield* browser.open({ url, allowedOrigins: [new URL(url).origin] })
                return browser.pid
              }),
            )
            assert.notEqual(secondPid, first.pid, 'each thread launches its own browser')
            assert.isFalse(yield* alive(secondPid), 'thread-b left a browser behind')
          }),
        ),
      ).pipe(Effect.provide(NodeServices.layer)),
    { timeout: 180_000 },
  )

  it.effect(
    'a ref is refused once the page has navigated',
    () =>
      Effect.scoped(
        withServer(url =>
          Effect.scoped(
            Effect.gen(function* () {
              const browser = yield* openThreadBrowser('thread-c')
              yield* browser.open({ url, allowedOrigins: [new URL(url).origin] })
              const snapshot = yield* browser.snapshot
              const button = yield* firstButton(snapshot.refs)
              yield* browser.act({ command: 'goto', url })
              const refused = yield* browser.act({ command: 'click', ref: button.ref }).pipe(
                Effect.catchTag('StaleRef', error => Effect.succeed(error)),
                Effect.catch(error => Effect.fail(new Error(`expected a StaleRef, got ${String(error)}`))),
              )
              assert.instanceOf(refused, StaleRef, `refused as a stale ref: ${String(refused)}`)
              assert.include(String(refused).toLowerCase(), 'stale', 'the message names the stale ref')
            }),
          ),
        ),
      ).pipe(Effect.provide(NodeServices.layer)),
    { timeout: 180_000 },
  )
})
