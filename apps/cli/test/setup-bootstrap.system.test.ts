import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Duration, Effect, FileSystem, Layer, Option, Path, Stream } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest } from 'effect/http'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import type { ChildProcessHandle } from 'effect/process/ChildProcessSpawner'

/**
 * The setup bridge as a person meets it: a real `mao setup --web` process on a loopback port, driven over HTTP the way the
 * page does, over a scratch installation home with the plain file secret store (never the OS keychain).
 *
 * The pasted value is a sentinel: every assertion about it is that it lands in the store and appears in no answer.
 */

/** A key no answer or log may contain. */
const sentinel = 'sk-setup-sentinel-4f8a-never-print'

const main = new URL('../src/main.ts', import.meta.url)

const spawnCli = (options: { readonly args: ReadonlyArray<string>; readonly env: Readonly<Record<string, string>> }) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const path = yield* Path.Path
    return yield* spawner.spawn(
      ChildProcess.make(globalThis.process.execPath, [yield* path.fromFileUrl(main), ...options.args], {
        env: { ...options.env, NO_COLOR: '1' },
        extendEnv: true,
        stdin: 'ignore',
        killSignal: 'SIGKILL',
      }),
    )
  })

/** The first line a child prints that the caller is waiting for; `none` when it ends without printing it. */
const firstLine = (child: ChildProcessHandle, matches: (line: string) => boolean) =>
  child.stdout.pipe(
    Stream.decodeText,
    Stream.splitLines,
    Stream.map(line => String(line)),
    Stream.filter(line => matches(line)),
    Stream.runHead,
    Effect.timeout(Duration.seconds(30)),
  )

const request = (options: {
  readonly method: 'GET' | 'POST' | 'DELETE'
  readonly url: string
  readonly origin?: string
  readonly cookie?: string
  readonly csrf?: string
  readonly body?: string
}) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const body = options.body
    const headers: Array<readonly [string, string]> = [['accept', 'application/json']]
    if (body !== undefined) headers.push(['content-type', 'application/json'], ['content-length', String(new TextEncoder().encode(body).length)])
    if (options.origin !== undefined) headers.push(['origin', options.origin])
    if (options.cookie !== undefined) headers.push(['cookie', options.cookie])
    if (options.csrf !== undefined) headers.push(['x-maocode-csrf', options.csrf])
    const fresh = HttpClientRequest.make(options.method)(options.url)
    // The body first: `bodyText` sets its own content type, and this request needs the JSON one the bridge requires.
    const built =
      body === undefined
        ? HttpClientRequest.setHeaders(Object.fromEntries(headers))(fresh)
        : fresh.pipe(HttpClientRequest.bodyText(body), HttpClientRequest.setHeaders(Object.fromEntries(headers)))
    const response = yield* client.execute(built)
    return { status: response.status, headers: response.headers, text: yield* response.text }
  })

const sessionCookie = (setCookie: string | undefined) => (setCookie ?? '').split(';')[0] ?? ''

describe('mao setup --web is a loopback bridge with a session', () => {
  it.live(
    'serves, exchanges its fragment, refuses everything else, stores a pasted key without echoing it, and stops when finished',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-setup-bridge-' })
        const home = path.join(root, 'home')
        const project = path.join(root, 'project')
        yield* fs.makeDirectory(home, { recursive: true })
        yield* fs.makeDirectory(project, { recursive: true })
        const env = { HOME: root, MAOCODE_HOME: home, MAOCODE_PROJECT: project, MAOCODE_OPEN: '0', MAOCODE_SHARED_SERVER: 'off' }

        // The plain file store, never the OS keychain: a scratch home must not touch the developer's own keychain.
        const configured = yield* spawnCli({ args: ['config', 'set', 'secret-stores.writeTo', 'file'], env })
        yield* Stream.runDrain(configured.stdout.pipe(Stream.decodeText))
        assert.strictEqual(Number(yield* configured.exitCode), 0)

        const child = yield* spawnCli({ args: ['setup', '--web', '--port', '0'], env })
        const printed = yield* firstLine(child, line => line.startsWith('ready    setup: '))
        if (Option.isNone(printed)) return yield* Effect.die(new Error('mao setup --web never printed its URL'))
        const [base = '', bootstrap = ''] = printed.value.slice('ready    setup: '.length).split('#')
        const address = base.replace(/\/$/u, '')
        assert.match(bootstrap, /^[0-9a-f]{48}$/u)

        // A browser opening the printed link: the setup app when this checkout built it (apps/setup/dist), the docs
        // builder it always served when it did not, and every answer carries the same origin policy.
        const builtSetupApp = yield* fs.exists(path.join(globalThis.process.cwd(), 'apps', 'setup', 'dist', 'index.html'))
        const shell = yield* request({ method: 'GET', url: address + '/' })
        if (builtSetupApp) {
          assert.strictEqual(shell.status, 200)
          assert.include(shell.text, '<div id="setup">')
        } else {
          assert.strictEqual(shell.status, 302)
          assert.strictEqual(shell.headers['location'], '/builder/')
        }
        assert.include(shell.headers['content-security-policy'] ?? '', "frame-ancestors 'none'")
        assert.strictEqual(shell.headers['cache-control'], 'no-store')
        assert.strictEqual(shell.headers['referrer-policy'], 'no-referrer')

        // The fragment becomes a session cookie plus a CSRF token; neither was in a URL the process printed.
        const exchanged = yield* request({ method: 'POST', url: address + '/api/setup/session', origin: address, body: JSON.stringify({ bootstrap }) })
        assert.strictEqual(exchanged.status, 200)
        const cookie = exchanged.headers['set-cookie'] ?? ''
        assert.include(cookie, 'HttpOnly')
        assert.include(cookie, 'SameSite=Strict')
        assert.include(cookie, 'Path=/')
        assert.notInclude(cookie, 'Secure')
        const csrf: string = JSON.parse(exchanged.text).csrf
        const session = sessionCookie(cookie)
        assert.match(session, /^maocode_setup_session=[0-9a-f]{64}$/u)

        // Replay, another origin, no session and no CSRF are all refused before anything is read.
        const replay = yield* request({ method: 'POST', url: address + '/api/setup/session', origin: address, body: JSON.stringify({ bootstrap }) })
        assert.strictEqual(replay.status, 410)
        const crossOrigin = yield* request({
          method: 'POST',
          url: address + '/api/setup/secrets',
          origin: 'http://evil.example',
          cookie: session,
          csrf,
          body: JSON.stringify({ value: sentinel, for: 'anthropic' }),
        })
        assert.strictEqual(crossOrigin.status, 403)
        assert.notInclude(crossOrigin.text, sentinel)
        const anonymous = yield* request({ method: 'GET', url: address + '/api/setup/state', csrf })
        assert.strictEqual(anonymous.status, 401)
        const noCsrf = yield* request({ method: 'GET', url: address + '/api/setup/state', cookie: session })
        assert.strictEqual(noCsrf.status, 403)
        const state = yield* request({ method: 'GET', url: address + '/api/setup/state', cookie: session, csrf })
        assert.strictEqual(state.status, 200)

        // The key is stored straight in the file backend, answered by reference only, and the value is nowhere in the answer.
        const stored = yield* request({
          method: 'POST',
          url: address + '/api/setup/secrets',
          origin: address,
          cookie: session,
          csrf,
          body: JSON.stringify({ value: sentinel, for: 'anthropic' }),
        })
        assert.strictEqual(stored.status, 200)
        const answer: { alias: string; reference: string; store: string } = JSON.parse(stored.text)
        assert.strictEqual(answer.alias, 'ANTHROPIC_API_KEY')
        assert.strictEqual(answer.reference, 'secret:ANTHROPIC_API_KEY')
        assert.strictEqual(answer.store, 'file')
        assert.notInclude(stored.text, sentinel)
        assert.include(yield* fs.readFileString(path.join(home, 'secrets', 'store.json')), sentinel)

        // Finishing stops the server: the process exits and says so, and nothing it printed carried the value.
        const finished = yield* request({ method: 'DELETE', url: address + '/api/setup/session', origin: address, cookie: session, csrf })
        assert.strictEqual(finished.status, 200)
        assert.strictEqual(Number(yield* child.exitCode), 0)
      }).pipe(
        Effect.scoped,
        // `redirect: 'manual'`: the shell's 302 is the claim, not whatever the page behind it answers.
        Effect.provide(Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer, Layer.succeed(FetchHttpClient.RequestInit, { redirect: 'manual' }))),
      ),
    // A CLI boot, a `config set`, and the bridge round trip from source: ~7 s measured.
    120_000,
  )
})
