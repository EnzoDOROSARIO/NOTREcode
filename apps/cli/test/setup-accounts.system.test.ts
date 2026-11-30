import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Duration, Effect, FileSystem, Layer, Option, Path, Schema, Stream } from 'effect'
import { FetchHttpClient, HttpClient, HttpClientRequest } from 'effect/http'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import type { ChildProcessHandle } from 'effect/process/ChildProcessSpawner'

/**
 * The setup app's Accounts step against the real bridge: the CLI logins already on this machine, read over loopback the
 * way the page reads them, adopted one row at a time, and never listed with the path its login lives in.
 *
 * The scratch home holds one fake official login (a `~/.claude` directory, which is all detection checks); every other
 * CLI's home is pointed inside the scratch root too, so a variable set on the machine running the test cannot add a login
 * the assertions do not expect.
 */

const main = new URL('../src/main.ts', import.meta.url)
/** The repository this checkout is: the setup app's build resolves its own root from there. */
const repo = `${import.meta.dirname}/../../..`

const spawnNode = (options: { readonly args: ReadonlyArray<string>; readonly env: Readonly<Record<string, string>> }) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    return yield* spawner.spawn(
      ChildProcess.make(globalThis.process.execPath, options.args, {
        cwd: repo,
        env: { ...options.env, NO_COLOR: '1' },
        extendEnv: true,
        stdin: 'ignore',
        killSignal: 'SIGKILL',
      }),
    )
  })

const spawnCli = (options: { readonly args: ReadonlyArray<string>; readonly env: Readonly<Record<string, string>> }) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    return yield* spawnNode({ args: [yield* path.fromFileUrl(main), ...options.args], env: options.env })
  })

/**
 * `mao setup --web` serves a page, so a checkout that built neither refuses the command. This walk only calls the API,
 * and it names `--page app`, which is the page it builds here when the checkout has none.
 */
const ensureSetupAppBuilt = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const built = path.join(repo, 'apps', 'setup', 'dist', 'index.html')
  if (yield* fs.exists(built)) return
  const build = yield* spawnNode({ args: [path.join(repo, 'apps', 'setup', 'src', 'build.ts')], env: {} })
  yield* Stream.runDrain(build.stdout.pipe(Stream.decodeText))
  yield* Stream.runDrain(build.stderr.pipe(Stream.decodeText))
  assert.strictEqual(Number(yield* build.exitCode), 0, 'the setup app builds when the checkout has no dist')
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

interface Answered {
  readonly status: number
  readonly text: string
}

/** Every shape a route answers here: a page of logins, an adoption, or the refusal that names the next step. */
const Answer = Schema.Struct({
  logins: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        kind: Schema.String,
        adoptable: Schema.Boolean,
        account: Schema.NullOr(Schema.String),
        hint: Schema.String,
      }),
    ),
  ),
  pending: Schema.optionalKey(Schema.Int),
  accounts: Schema.optionalKey(Schema.Array(Schema.Json)),
  adopted: Schema.optionalKey(Schema.Array(Schema.String)),
  error: Schema.optionalKey(Schema.String),
  hint: Schema.optionalKey(Schema.String),
})

/** What the session exchange answers: the CSRF token every later call repeats. */
const Exchange = Schema.Struct({ csrf: Schema.String })

/** The JSON one route answered, decoded once at this boundary: a route that answers another shape fails here. */
const decode = (answered: Answered) => Schema.decodeUnknownSync(Answer)(JSON.parse(answered.text))

/** The logins a `GET /api/setup/accounts` answer lists, as the setup page reads them. */
const answerOf = (answered: Answered) => {
  const body = decode(answered)
  return { logins: body.logins ?? [], pending: body.pending ?? -1, accounts: body.accounts ?? [] }
}

describe('mao setup --web lists and adopts the CLI logins already on this machine', () => {
  it.live(
    'lists a detected login by kind without its path, adopts it only when the page asks, and refuses an id it never detected',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-setup-accounts-' })
        const home = path.join(root, 'home')
        const project = path.join(root, 'project')
        yield* fs.makeDirectory(home, { recursive: true })
        yield* fs.makeDirectory(project, { recursive: true })
        // One fake Claude Code login: detection checks that the directory exists and never opens a file in it.
        const claude = path.join(root, '.claude')
        yield* fs.makeDirectory(claude, { recursive: true })
        const env = {
          HOME: root,
          MAOCODE_HOME: home,
          MAOCODE_PROJECT: project,
          MAOCODE_OPEN: '0',
          MAOCODE_SHARED_SERVER: 'off',
          // Every official CLI that reads its own variable is pointed inside this scratch root: only the fake login exists.
          CLAUDE_CONFIG_DIR: claude,
          CODEX_HOME: path.join(root, '.codex'),
          XDG_DATA_HOME: path.join(root, '.local', 'share'),
          COPILOT_HOME: path.join(root, '.copilot'),
          VIBE_HOME: path.join(root, '.vibe'),
        }

        yield* ensureSetupAppBuilt

        // The plain file store, never the OS keychain: a scratch home must not touch the developer's own keychain.
        const configured = yield* spawnCli({ args: ['config', 'set', 'secret-stores.writeTo', 'file'], env })
        yield* Stream.runDrain(configured.stdout.pipe(Stream.decodeText))
        assert.strictEqual(Number(yield* configured.exitCode), 0)

        const child = yield* spawnCli({ args: ['setup', '--web', '--port', '0', '--page', 'app'], env })
        const printed = yield* firstLine(child, line => line.startsWith('ready    setup: '))
        if (Option.isNone(printed)) return yield* Effect.die(new Error('mao setup --web never printed its URL'))
        const [base = '', bootstrap = ''] = printed.value.slice('ready    setup: '.length).split('#')
        const address = base.replace(/\/$/u, '')

        const exchanged = yield* request({ method: 'POST', url: address + '/api/setup/session', origin: address, body: JSON.stringify({ bootstrap }) })
        assert.strictEqual(exchanged.status, 200, exchanged.text)
        const cookie = (exchanged.headers['set-cookie'] ?? '').split(';')[0] ?? ''
        const csrf = Schema.decodeUnknownSync(Exchange)(JSON.parse(exchanged.text)).csrf

        // The page reads the logins before anything is written: nothing here adopted a login the person did not click.
        const listed = yield* request({ method: 'GET', url: address + '/api/setup/accounts', cookie, csrf })
        assert.strictEqual(listed.status, 200, listed.text)
        const before = answerOf(listed)
        const detected = before.logins.find(login => login.kind === 'claude')
        assert.isDefined(detected, 'the fake ~/.claude login is listed: ' + listed.text)
        assert.strictEqual(detected?.adoptable, true)
        assert.isNull(detected?.account)
        assert.strictEqual(before.pending, 1)
        assert.deepStrictEqual(before.accounts, [], 'a detection lists the login; it adopts nothing')
        // The row names the CLI, never the directory the login lives in: the page learns no credential path.
        assert.notInclude(listed.text, root, 'no scratch home path reaches the page')
        assert.notInclude(listed.text, '.claude', 'no profile directory reaches the page')

        // An id this machine never detected is refused with the step that changes the answer.
        const unknown = yield* request({
          method: 'POST',
          url: address + '/api/setup/accounts/adopt',
          origin: address,
          cookie,
          csrf,
          body: JSON.stringify({ id: 'nope' }),
        })
        assert.strictEqual(unknown.status, 404, unknown.text)
        const refusal = decode(unknown)
        assert.include(refusal.error ?? '', 'nope')
        assert.include(refusal.hint ?? '', 'mao accounts detect')

        // Adopting the row creates the account through accounts.adopt, on the CLI's own profile.
        const adopted = yield* request({
          method: 'POST',
          url: address + '/api/setup/accounts/adopt',
          origin: address,
          cookie,
          csrf,
          body: JSON.stringify({ id: 'claude' }),
        })
        assert.strictEqual(adopted.status, 200, adopted.text)
        assert.deepStrictEqual(decode(adopted).adopted, ['claude-default'])

        const after = answerOf(yield* request({ method: 'GET', url: address + '/api/setup/accounts', cookie, csrf }))
        assert.strictEqual(after.pending, 0, 'the adopted login is no longer waiting')
        assert.strictEqual(after.logins.find(login => login.kind === 'claude')?.account, 'claude-default')
        assert.strictEqual(after.accounts.length, 1)

        // Finishing stops the server: the process exits and says so.
        const finished = yield* request({ method: 'DELETE', url: address + '/api/setup/session', origin: address, cookie, csrf })
        assert.strictEqual(finished.status, 200)
        assert.strictEqual(Number(yield* child.exitCode), 0)
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer))),
    // A CLI boot, a `config set`, and the bridge round trip from source: the same ~7 s the bootstrap walk measures.
    120_000,
  )
})
