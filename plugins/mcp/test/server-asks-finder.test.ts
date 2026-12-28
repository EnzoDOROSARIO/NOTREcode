import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { type Participant, withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin, type Plugin } from '@notrecode/kernel/plugin'
import { Effect, Schema } from 'effect'
import { mcpServersAdd, mcpServersConfig, mcpServersDisable, mcpServersEnable } from '../src/contracts/servers.ts'
import { mcpPlugin } from '../src/index.ts'
import { services } from './harness.ts'

/**
 * The second review (points A to C of the finder run): a key an agent may not write, a key a stored server hides, and
 * a value an agent may name that must pass. Each test is one line of the finder's list, written red before the fix.
 */

const local: Participant = { id: 'local', kind: 'human' }
const agentOf = (onBehalfOf: Participant): Participant => ({ id: 'notes-agent', kind: 'agent', onBehalfOf })

const approvalsGetMode = defineOperation({
  id: 'approvals.getMode',
  kind: 'query',
  input: Schema.Struct({}),
  output: Schema.Struct({ mode: Schema.String, source: Schema.String }),
})

const modeOf = (mode: string): Plugin =>
  definePlugin({
    id: 'stand-in-mode',
    version: '1.0.0',
    operations: [approvalsGetMode],
    setup: Effect.succeed([contribute(approvalsGetMode).impl({ name: 'fixed', run: () => Effect.succeed({ mode, source: 'test' }) })]),
  })

const threadsGet = defineOperation({
  id: 'threads.get',
  kind: 'query',
  input: Schema.Struct({ thread: Schema.String }),
  output: Schema.Struct({ createdBy: Schema.Struct({ id: Schema.String }) }),
})

const creatorOf = (): Plugin =>
  definePlugin({
    id: 'stand-in-threads',
    version: '1.0.0',
    operations: [threadsGet],
    setup: Effect.succeed([contribute(threadsGet).impl({ name: 'fixed', run: () => Effect.succeed({ createdBy: { id: 'nobody' } }) })]),
  })

const kernelIn = (mode: string) => makeKernel([mcpPlugin({ connectTimeout: '1 second' }), modeOf(mode), creatorOf()])
type Kernel = Effect.Success<ReturnType<typeof kernelIn>>

/** What a call answers: its tagged error (`_tag`, `reason`, a question's `change`), or nothing when it passed. */
type Answer = {
  readonly _tag?: string
  readonly reason?: string
  readonly change?: { readonly rows: ReadonlyArray<{ readonly label: string; readonly now: string; readonly after: string }> }
}

/** The input of one call: a server to add, or the name of one to enable. */
type CallInput = { readonly server?: ReturnType<typeof stdio> | ReturnType<typeof http>; readonly name?: string }

const answerOf = (kernel: Kernel, participant: Participant, operation: 'add' | 'enable', input: CallInput): Effect.Effect<Answer> =>
  withInvocation({ participant, scope: {}, correlationId: `finder-${operation}` })(
    (operation === 'add' ? kernel.invokeEncoded(mcpServersAdd.id, input) : kernel.invokeEncoded(mcpServersEnable.id, input)).pipe(
      Effect.as({}),
      // SAFETY: a kernel error is a tagged error; `Answer` names only the fields the assertions read.
      Effect.catch(error => Effect.succeed(error as Answer)),
    ),
  )

/** An agent's add is refused before any question: the deny names the field and is not a question. */
const refused = (answer: Answer) => {
  assert.strictEqual(answer._tag, 'OperationDenied', JSON.stringify(answer))
  return answer.reason ?? ''
}

/** An agent's call passes the refusal: it is a question (or passes outright), never a deny. */
const notRefused = (answer: Answer) => {
  assert.notStrictEqual(answer._tag, 'OperationDenied', JSON.stringify(answer))
}

const stdio = (args: ReadonlyArray<string>, env?: Record<string, string>) => ({
  name: 'finder',
  transport: { _tag: 'Stdio' as const, command: 'tool', args: [...args], ...(env === undefined ? {} : { env }) },
})
const http = (url: string, headers?: Record<string, string>) => ({
  name: 'finder',
  transport: { _tag: 'Http' as const, url, ...(headers === undefined ? {} : { headers }) },
})

/**
 * A key a person saved for a server, read back as the question an agent's enable asks: the stored server is seeded by
 * the person, disabled, then enabled by an agent. Returns the question's rows as text, which must not show the values.
 */
const questionShows = (server: ReturnType<typeof stdio> | ReturnType<typeof http>) =>
  Effect.gen(function* () {
    const kernel = yield* kernelIn('ask')
    yield* withInvocation({ participant: local, scope: {}, correlationId: 'seed' })(kernel.invoke(mcpServersAdd, { server, replace: true }))
    yield* withInvocation({ participant: local, scope: {}, correlationId: 'off' })(kernel.invoke(mcpServersDisable, { name: 'finder' }))
    const answer = yield* answerOf(kernel, agentOf(local), 'enable', { name: 'finder' })
    assert.strictEqual(answer._tag, 'ApprovalRequired', JSON.stringify(answer))

    return JSON.stringify(answer.change?.rows ?? [])
  })

describe('finder A: a key an agent may not write is refused, and a stored one is hidden', () => {
  it.live('a connection error identifies the program without repeating its directory', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('ask')
        const server = { name: 'absent', transport: { _tag: 'Stdio' as const, command: '/private-fixture/missing-tool' } }
        const status = yield* withInvocation({ participant: local, scope: {}, correlationId: 'offline' })(kernel.invoke(mcpServersAdd, { server }))
        assert.include(status.target, 'missing-tool')
        assert.notInclude(JSON.stringify(status), 'private-fixture')
      }),
    ).pipe(Effect.provide(services())),
  )
  it.live('the question and configuration report share the same display rules', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('ask')
        const base = stdio(['sh', '-c', 'tool --password sample/value'])
        const server = { ...base, transport: { ...base.transport, cwd: '/work/token=sample' }, subscribe: ['sample/path'], tools: ['sample/tool'] }
        assert.notInclude(yield* questionShows(server), 'sample')
        yield* withInvocation({ participant: local, scope: {}, correlationId: 'seed' })(kernel.invoke(mcpServersAdd, { server, replace: true }))
        const report = yield* kernel.invoke(mcpServersConfig, { name: server.name })
        assert.notInclude(JSON.stringify(report), 'sample')
        assert.include(JSON.stringify(report), '"subscribe":["(hidden)"]')
        assert.include(JSON.stringify(report), '"tools":["(hidden)"]')
        const extra = stdio([], { CUSTOM: 'opaque-value' })
        yield* withInvocation({ participant: local, scope: {}, correlationId: 'update' })(
          kernel.invoke(mcpServersAdd, { server: extra, replace: true }),
        )
        const current = yield* kernel.invoke(mcpServersConfig, { name: extra.name })
        assert.notInclude(JSON.stringify(current), 'opaque-value')
      }),
    ).pipe(Effect.provide(services())),
  )
  // A1: an address inside an argument or an environment value.
  it.live('A1 an address with a key query or a provider path inside an argument is refused and hidden', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('ask')
        refused(yield* answerOf(kernel, agentOf(local), 'add', { server: stdio(['mcp-remote', 'https://h.example/mcp?api_key=abc123']) }))
        refused(yield* answerOf(kernel, agentOf(local), 'add', { server: stdio(['mcp-remote', 'https://h.example/fc-abcdef123456/mcp']) }))
        const shown = yield* questionShows(stdio(['mcp-remote', 'https://h.example/mcp?api_key=abc123']))
        assert.notInclude(shown, 'abc123')
      }),
    ).pipe(Effect.provide(services())),
  )

  it.live('A1 an environment value that holds an address with a key query or a provider path is refused and hidden', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('ask')
        refused(yield* answerOf(kernel, agentOf(local), 'add', { server: stdio([], { ENDPOINT: 'https://h.example/mcp?token=abc123' }) }))
        refused(yield* answerOf(kernel, agentOf(local), 'add', { server: stdio([], { ENDPOINT: 'https://h.example/fc-abcdef123456/mcp' }) }))
        const shown = yield* questionShows(stdio([], { ENDPOINT: 'https://h.example/mcp?token=abc123' }))
        assert.notInclude(shown, 'abc123')
      }),
    ).pipe(Effect.provide(services())),
  )

  // A2: quoted values, in a shell string and in JSON.
  it.live('A2 a quoted key inside a shell string is refused and hidden', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('ask')
        refused(yield* answerOf(kernel, agentOf(local), 'add', { server: stdio(['-c', 'API_KEY="abc123" run']) }))
        const shown = yield* questionShows(stdio(['-c', 'API_KEY="abc123" run']))
        assert.notInclude(shown, 'abc123')
      }),
    ).pipe(Effect.provide(services())),
  )

  it.live('A2 a JSON key inside an argument is refused and hidden', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('ask')
        refused(yield* answerOf(kernel, agentOf(local), 'add', { server: stdio(['--config', '{"apiKey":"abc123"}']) }))
        const shown = yield* questionShows(stdio(['--config', '{"apiKey":"abc123"}']))
        assert.notInclude(shown, 'abc123')
      }),
    ).pipe(Effect.provide(services())),
  )

  // A3: one-word names of a credential.
  it.live('A3 a one-word credential name (APIKEY, --apikey, ?apikey=, x-apikey) is refused and hidden', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('ask')
        refused(yield* answerOf(kernel, agentOf(local), 'add', { server: stdio([], { APIKEY: 'abc123' }) }))
        refused(yield* answerOf(kernel, agentOf(local), 'add', { server: stdio(['--apikey', 'abc123']) }))
        refused(yield* answerOf(kernel, agentOf(local), 'add', { server: http('https://h.example/mcp?apikey=abc123') }))
        refused(yield* answerOf(kernel, agentOf(local), 'add', { server: http('https://h.example', { 'x-apikey': 'abc123' }) }))
        assert.notInclude(yield* questionShows(stdio([], { APIKEY: 'abc123' })), 'abc123')
        assert.notInclude(yield* questionShows(http('https://h.example', { 'x-apikey': 'abc123' })), 'abc123')
      }),
    ).pipe(Effect.provide(services())),
  )

  // A4: a user part without a password.
  it.live('A4 a token in the user part of an address, with no password after it, is refused and hidden', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('ask')
        refused(yield* answerOf(kernel, agentOf(local), 'add', { server: http('https://ghp_abc123@h.example/') }))
        refused(yield* answerOf(kernel, agentOf(local), 'add', { server: stdio(['git+https://abc123tokenvalue@h.example/x']) }))
        assert.notInclude(yield* questionShows(http('https://ghp_abc123@h.example/')), 'ghp_abc123')
      }),
    ).pipe(Effect.provide(services())),
  )

  // A5: a number under a password-like name.
  it.live('A5 a number under a password name is a key; a number under another name passes', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('ask')
        refused(yield* answerOf(kernel, agentOf(local), 'add', { server: stdio([], { DB_PASSWORD: '12345678' }) }))
        notRefused(yield* answerOf(kernel, agentOf(local), 'add', { server: stdio([], { DB_PORT: '12345678' }) }))
      }),
    ).pipe(Effect.provide(services())),
  )

  // A6: the Token scheme is a key, like Bearer, and a stored one is hidden.
  it.live('A6 Authorization: Token is refused, and a stored Token value is not shown', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('ask')
        refused(yield* answerOf(kernel, agentOf(local), 'add', { server: stdio(['--header', 'Authorization: Token abc123']) }))
        const shown = yield* questionShows(stdio(['--header', 'Authorization: Token abc123']))
        assert.notInclude(shown, 'abc123')
      }),
    ).pipe(Effect.provide(services())),
  )
})

describe('finder B: a name that ends in url, type, dir and the like is not a key; a readable path segment passes', () => {
  // B7
  it.live('B7 AUTH_URL, AUTH_TYPE and SESSION_DIR pass; a key inside an AUTH_URL value is still refused', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('ask')
        notRefused(yield* answerOf(kernel, agentOf(local), 'add', { server: stdio([], { AUTH_URL: 'https://id.example/login' }) }))
        notRefused(yield* answerOf(kernel, agentOf(local), 'add', { server: stdio([], { AUTH_TYPE: 'oauth' }) }))
        notRefused(yield* answerOf(kernel, agentOf(local), 'add', { server: stdio([], { SESSION_DIR: 'data/sessions' }) }))
        refused(yield* answerOf(kernel, agentOf(local), 'add', { server: stdio([], { AUTH_URL: 'https://h/?token=abc123' }) }))
      }),
    ).pipe(Effect.provide(services())),
  )

  // B8
  it.live('B8 a readable address path segment passes; the narrow key shapes in a segment are refused', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('ask')
        notRefused(yield* answerOf(kernel, agentOf(local), 'add', { server: http('https://h.example/my-long-project-name-for-the-host-mcp') }))
        refused(yield* answerOf(kernel, agentOf(local), 'add', { server: http('https://h.example/0123456789abcdef0123456789abcdef') }))
      }),
    ).pipe(Effect.provide(services())),
  )
})

describe('finder C: what a question shows (C9)', () => {
  it.live('C9 the card identifies the host and labels a private path', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const shown = yield* questionShows(stdio([], { KEYCLOAK_URL: 'https://id.example', KEY_FILE: '~/k.pem' }))
        assert.include(shown, 'https://id.example')
        assert.notInclude(shown, '~/k.pem')
        assert.include(shown, '(hidden)')
        const nested = yield* questionShows(stdio(['unfamiliar', 'private/value']))
        assert.include(nested, 'tool')
        assert.notInclude(nested, 'private')
        const web = yield* questionShows(http('https://h.example/private/value?custom=unknown'))
        assert.include(web, 'h.example')
        assert.notInclude(web, 'private')
        assert.notInclude(web, 'unknown')
      }),
    ).pipe(Effect.provide(services())),
  )
})

describe('second look: digest pins pass; a key in a fragment, an encoded name or a dash value after a password option is refused', () => {
  it.live('a digest pin (pkg@sha256:<hex>, an image by digest, sha512-<base64>) is not a key and is not refused', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('ask')
        const hex = 'a1'.repeat(32)
        const base64 = 'Ab3+'.repeat(20) + '=='
        notRefused(yield* answerOf(kernel, agentOf(local), 'add', { server: stdio(['pkg@sha256:' + hex]) }))
        notRefused(yield* answerOf(kernel, agentOf(local), 'add', { server: stdio(['run', 'ghcr.io/x/y@sha256:' + hex]) }))
        notRefused(yield* answerOf(kernel, agentOf(local), 'add', { server: stdio(['sha512-' + base64]) }))
      }),
    ).pipe(Effect.provide(services())),
  )

  it.live('a key as a pair in the fragment is refused and hidden', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('ask')
        refused(yield* answerOf(kernel, agentOf(local), 'add', { server: http('https://h.example/mcp#token=abc123') }))
        assert.notInclude(yield* questionShows(http('https://h.example/mcp#token=abc123')), 'abc123')
      }),
    ).pipe(Effect.provide(services())),
  )

  it.live('a percent-encoded key name in a query is decoded and refused', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('ask')
        refused(yield* answerOf(kernel, agentOf(local), 'add', { server: http('https://h.example/mcp?api%5Fkey=abc123') }))
      }),
    ).pipe(Effect.provide(services())),
  )

  it.live('a value that starts with a dash after a password option is refused; after a long option it is not a value', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('ask')
        refused(yield* answerOf(kernel, agentOf(local), 'add', { server: stdio(['--password', '-hunter2']) }))
        notRefused(yield* answerOf(kernel, agentOf(local), 'add', { server: stdio(['--password', '--verbose']) }))
      }),
    ).pipe(Effect.provide(services())),
  )
})

const dockerOf = (args: ReadonlyArray<string>) => ({
  name: 'finder',
  transport: { _tag: 'Stdio' as const, command: 'docker', args: [...args] },
})

describe('user and stdin options: a user:password after -u or --user is a key; a container -u is user:group; a source option takes no value', () => {
  it.live('a user:password after -u, --user=, or glued to -u is refused and hidden from the question', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('ask')
        refused(yield* answerOf(kernel, agentOf(local), 'add', { server: stdio(['-u', 'name:hunter2']) }))
        refused(yield* answerOf(kernel, agentOf(local), 'add', { server: stdio(['--user=name:hunter2']) }))
        refused(yield* answerOf(kernel, agentOf(local), 'add', { server: stdio(['-uname:hunter2']) }))
        assert.notInclude(yield* questionShows(stdio(['-u', 'name:hunter2'])), 'hunter2')
        for (const server of [stdio(['-u', 'name:sample/value']), dockerOf(['run', 'image', 'curl', '-u', 'name:sample'])]) {
          refused(yield* answerOf(kernel, agentOf(local), 'add', { server }))
          assert.notInclude(yield* questionShows(server), 'sample')
        }
      }),
    ).pipe(Effect.provide(services())),
  )

  it.live('ordinary -u values pass: a numeric uid pair, a URL, a bare name, a variable pair, and docker run -u user:group', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('ask')
        notRefused(yield* answerOf(kernel, agentOf(local), 'add', { server: stdio(['-u', '1000:1000']) }))
        notRefused(yield* answerOf(kernel, agentOf(local), 'add', { server: stdio(['-u', 'https://host/x']) }))
        notRefused(yield* answerOf(kernel, agentOf(local), 'add', { server: stdio(['-u', 'name']) }))
        notRefused(yield* answerOf(kernel, agentOf(local), 'add', { server: stdio(['-u', '${USER}:${PASS}']) }))
        notRefused(yield* answerOf(kernel, agentOf(local), 'add', { server: dockerOf(['run', '-u', 'node:node', 'image']) }))
      }),
    ).pipe(Effect.provide(services())),
  )

  it.live('docker login --password-stdin followed by a short option is not refused: the option after a stdin source takes no password', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('ask')
        notRefused(yield* answerOf(kernel, agentOf(local), 'add', { server: dockerOf(['login', '--password-stdin', '-u', 'me']) }))
      }),
    ).pipe(Effect.provide(services())),
  )
})
