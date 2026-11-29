import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@maocode/kernel'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Effect, FileSystem, Stream } from 'effect'
import { createServer } from 'vite'
import { BrowserRefused, browserSnapshot } from '../src/contracts.ts'
import { makeSidecarDriver } from '../src/driver.ts'
import { browserPlugin } from '../src/plugin.ts'

/**
 * The claim these tests make: a thread's browser is a real Chromium, in a process this installation started and a
 * profile it made, that a caller drives over the plugin's own operations and that is gone when the thread is closed —
 * and that no browser is started at all when the plugin is off or the profile would be one a person signs in to.
 *
 * Nothing is mocked: the fixture page is served by Vite on an ephemeral port, the sidecar is the real child, and "gone"
 * is `ps` finding no such pid. Chromium is not sandboxed by these tests: OS sandbox, egress and portal grants are the
 * plan's remaining chunks.
 */

const profileMarker = 'maocode-browser-'

/** Whether the OS still has this pid: `ps -p` exits non-zero for a pid that is gone. */
const alive = (pid: number) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const handle = yield* spawner.spawn(ChildProcess.make('ps', ['-p', String(pid)]))
    const [code, out] = yield* Effect.all([handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout))], { concurrency: 'unbounded' })
    return Number(code) === 0 && out.includes(String(pid))
  })

const fixtureServer = Effect.acquireRelease(
  Effect.promise(async () => {
    const server = await createServer({
      root: `${import.meta.dirname}/fixture`,
      configFile: false,
      logLevel: 'silent',
      server: { host: '127.0.0.1', port: 0 },
    })
    await server.listen()
    const url = server.resolvedUrls?.local[0]
    if (url === undefined) throw new Error('the fixture server did not report a URL')
    return { server, url }
  }),
  ({ server }) => Effect.promise(() => server.close()),
)

describe('thread browser', () => {
  it.effect(
    'navigates, snapshots refs, clicks, reads the result and leaves no process behind, one browser per thread',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* fixtureServer
          const fs = yield* FileSystem.FileSystem
          const driver = yield* makeSidecarDriver()
          const url = new URL(fixture.url).origin
          try {
            yield* driver.navigate({ threadId: 'thread-a', url })
            const first = yield* driver.snapshot('thread-a')
            assert.strictEqual(first.url, `${url}/`, 'the page the fixture server serves')
            const button = first.nodes.find(node => node.role === 'button' && node.name === 'Say hello')
            assert.isDefined(button, `the snapshot names the button: ${JSON.stringify(first.nodes)}`)
            if (button === undefined) return yield* Effect.die('the snapshot did not contain the button')
            assert.isTrue(
              first.nodes.every(node => node.name !== 'Hello, Ada'),
              'the page has not changed before the click',
            )

            yield* driver.click({ threadId: 'thread-a', ref: button.ref })
            const after = yield* driver.snapshot('thread-a')
            assert.isTrue(
              after.nodes.some(node => node.role === 'status' && node.name === 'Hello, Ada'),
              `the click changed the page: ${JSON.stringify(after.nodes)}`,
            )
            assert.isAbove(after.generation, first.generation, 'each snapshot mints its own refs')
            assert.strictEqual(after.nodes.find(node => node.role === 'button')?.ref, `g${after.generation}e1`, 'a ref names the snapshot that minted it')

            const entries = yield* driver.console('thread-a')
            assert.isTrue(
              entries.some(entry => entry.text === 'greeted'),
              `the page logged through the sidecar: ${JSON.stringify(entries)}`,
            )
            const network = yield* driver.network('thread-a')
            assert.isTrue(
              network.some(entry => entry.url.startsWith(url) && entry.status === 200),
              `the request metadata names the fixture document: ${JSON.stringify(network)}`,
            )

            const session = yield* driver.describe('thread-a')
            assert.include(session.profileDir, profileMarker, 'the profile is one this installation made')
            assert.notInclude(session.profileDir, 'Application Support', 'never a profile a person is signed into')
            assert.isTrue(yield* fs.exists(session.profileDir), 'the profile exists while the browser runs')
            assert.isTrue(yield* alive(session.pid), 'the sidecar process is running')

            // A second thread gets its own sidecar: closing the first leaves the second untouched.
            yield* driver.navigate({ threadId: 'thread-b', url })
            const second = yield* driver.describe('thread-b')
            assert.notEqual(second.pid, session.pid, 'each thread owns its own sidecar process')
            assert.notEqual(second.profileDir, session.profileDir, 'each thread owns its own profile')

            yield* driver.close('thread-a')
            assert.isFalse(yield* alive(session.pid), 'closing a thread leaves no sidecar process behind')
            assert.isFalse(yield* fs.exists(session.profileDir), 'closing a thread removes its profile')
            assert.isTrue(yield* alive(second.pid), 'the other thread keeps its browser')
          } finally {
            yield* driver.closeAll
          }
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
    { timeout: 120_000 },
  )

  it.effect(
    'never opens a profile a person signs in to, and a worker browser that cannot run refuses instead of borrowing one',
    () =>
      Effect.gen(function* () {
        const driver = yield* makeSidecarDriver({ profileRoot: `${import.meta.dirname}/fixture/Library/Application Support/Google/Chrome` })
        const refused = yield* driver.navigate({ threadId: 'thread-c', url: 'http://127.0.0.1:1/' }).pipe(Effect.flip)
        try {
          assert.instanceOf(refused, BrowserRefused)
          assert.include(refused.message, 'browser people sign in to', 'the refusal names what was refused')
          assert.include(refused.hint, 'profileRoot', 'the hint names the setting to change')
        } finally {
          yield* driver.closeAll
        }
      }).pipe(Effect.provide(NodeServices.layer)),
    { timeout: 30_000 },
  )

  it.effect(
    'is off by default: every operation refuses and names how to turn it on',
    () =>
      Effect.gen(function* () {
        const kernel = yield* makeKernel([browserPlugin({})])
        const refused = yield* kernel.invoke(browserSnapshot, { threadId: 'thread-d' }).pipe(Effect.flip)
        assert.instanceOf(refused, BrowserRefused)
        assert.include(refused.hint, 'agent-browser.enabled', 'the hint names the setting to turn on')
      }).pipe(Effect.provide(NodeServices.layer)),
    { timeout: 30_000 },
  )
})
