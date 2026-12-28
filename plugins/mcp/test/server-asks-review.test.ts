import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { type Participant, withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin, type Plugin } from '@notrecode/kernel/plugin'
import { McpServerAsks } from '@notrecode/runtime-contracts/mcp-server-asks'
import { Effect, Option, Schema } from 'effect'
import { Kernel as KernelService } from '@notrecode/kernel/kernel-service'
import { sessionsSettingsApply } from '../../sessions/src/settings-contracts.ts'
import { mcpServersAdd, mcpServersDisable, mcpServersEnable } from '../src/contracts/servers.ts'
import { mcpPlugin } from '../src/index.ts'
import { services } from './harness.ts'

/**
 * The review of the first version: spellings of a reference, the key shapes an agent may not write (in arguments, in
 * addresses, in environment values), what a question shows, and who a person's own call is. Each test names the point of
 * the review it holds.
 */

const local: Participant = { id: 'local', kind: 'human' }
const docsUrl = 'http://127.0.0.1:9/mcp'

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

/** What a refused call answers: its tagged error (`_tag`, `reason`, and the `change` of a question), or nothing when it passed. */
type Refusal = {
  readonly _tag?: string
  readonly reason?: string
  readonly target?: string
  readonly change?: { readonly rows: ReadonlyArray<{ readonly label: string; readonly now: string; readonly after: string }> }
}

const refusalOf = (kernel: Kernel, participant: Participant, input: { server: unknown; replace?: boolean }): Effect.Effect<Refusal | undefined> =>
  withInvocation({ participant, scope: {}, correlationId: 'review' })(
    kernel.invokeEncoded(mcpServersAdd.id, input).pipe(
      Effect.as(undefined),
      // SAFETY: a kernel error is a tagged error; `Refusal` names only the fields the assertions read, and a missing field reads as absent.
      Effect.catch(error => Effect.succeed(error as Refusal)),
    ),
  )

const agentOf = (onBehalfOf: Participant): Participant => ({ id: 'notes-agent', kind: 'agent', onBehalfOf })

const asked = (refusal: Refusal | undefined) => {
  assert.strictEqual(refusal?._tag, 'ApprovalRequired', JSON.stringify(refusal))
  return { reason: refusal?.reason ?? '', target: refusal?.target, change: refusal?.change }
}

const denied = (refusal: Refusal | undefined, field: string) => {
  assert.strictEqual(refusal?._tag, 'OperationDenied', JSON.stringify(refusal))
  assert.include(refusal?.reason ?? '', field)
  return refusal
}

const http = (headers: Record<string, string>) => ({ name: 'docs', transport: { _tag: 'Http' as const, url: docsUrl, headers } })
const stdio = (args: ReadonlyArray<string>, env?: Record<string, string>) => ({
  name: 'docs',
  transport: { _tag: 'Stdio' as const, command: 'tool', args: [...args], ...(env === undefined ? {} : { env }) },
})

describe('review: a reference is recognised by its spelling, not only by one exact spelling', () => {
  // Point 1: `Secrets.resolve` reads NOTRECODE_SECRET_<ALIAS upper-cased>, so a lower-case alias reaches SERVER_OWNER.
  it.live('a kept alias in any letter case is refused, and a spelling that is not an alias is refused too', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('ask')
        denied(yield* refusalOf(kernel, agentOf(local), { server: http({ Authorization: 'secret:server_owner' }) }), 'Authorization')
        denied(yield* refusalOf(kernel, agentOf(local), { server: http({ Authorization: 'secret:Mcp_Other_Token' }) }), 'Authorization')
        denied(yield* refusalOf(kernel, agentOf(local), { server: http({ 'X-Key': 'secret:SERVER OWNER' }) }), 'X-Key')
        denied(yield* refusalOf(kernel, agentOf(local), { server: http({ 'X-Note': ' secret:DOCS_TOKEN' }) }), 'X-Note')
      }),
    ).pipe(Effect.provide(services())),
  )
})

describe('review: credential shapes (T) — the broad value rule, the whole-word name rule and the paths that pass', () => {
  // Point 2: main's `looksSecret` pattern is restored for the redaction and the question.
  it.live('a long value of letters only, of hex only, or with a slash is a key for looksSecret, as on main', () =>
    Effect.scoped(
      Effect.gen(function* () {
        assert.isTrue(McpServerAsks.looksSecret('note', 'abcdefghijklmnopqrstuvwxyzabcdefghij'))
        assert.isTrue(McpServerAsks.looksSecret('note', 'abcdef0123456789abcdef0123456789'))
        assert.isTrue(McpServerAsks.looksSecret('note', 'abcdefghijklmnopqrstuvwxyz/0123456789abcdef'))
        const kernel = yield* kernelIn('ask')
        denied(yield* refusalOf(kernel, agentOf(local), { server: http({ 'X-Note': 'abcdefghijklmnopqrstuvwxyzabcdefghij' }) }), 'X-Note')
      }),
    ).pipe(Effect.provide(services())),
  )

  it.live('a bare argument keeps the narrow shape: a package name and a hash pass', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('ask')
        asked(
          yield* refusalOf(kernel, agentOf(local), {
            server: stdio(['abcdefghijklmnopqrstuvwxyzabcdefghij', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855']),
          }),
        )
      }),
    ).pipe(Effect.provide(services())),
  )

  it.live('an absolute, home or relative path in a value is not a key', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('ask')
        for (const path of [
          '/var/data/abcdefghijklmnopqrstuvwxyz0123456789/run',
          '~/abcdefghijklmnopqrstuvwxyz0123456789/run',
          './abcdefghijklmnopqrstuvwxyz0123456789/run',
        ])
          asked(yield* refusalOf(kernel, agentOf(local), { server: stdio([], { NOTE: path }) }))
      }),
    ).pipe(Effect.provide(services())),
  )

  // Point 3: keys that passed before and must be refused.
  it.live('a key in an argument is refused: an environment pair, a header pair, a header line, and a pair inside a longer string', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('ask')
        denied(yield* refusalOf(kernel, agentOf(local), { server: stdio(['-e', 'API_KEY=abcdef12345']) }), 'argument')
        denied(yield* refusalOf(kernel, agentOf(local), { server: stdio(['-H', 'Authorization: Bearer abcdef12345']) }), 'argument')
        denied(yield* refusalOf(kernel, agentOf(local), { server: stdio(['X-Api-Key: abcdef12345']) }), 'argument')
        denied(yield* refusalOf(kernel, agentOf(local), { server: stdio(['-c', 'API_KEY=abcdef12345 run']) }), 'argument')
      }),
    ).pipe(Effect.provide(services())),
  )

  it.live('a key-looking argument value of an option is refused, and a variable reference is not a key', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('ask')
        denied(yield* refusalOf(kernel, agentOf(local), { server: stdio(['--token', 'abcdef12345']) }), 'argument')
        asked(yield* refusalOf(kernel, agentOf(local), { server: stdio(['-e', 'API_KEY=$API_KEY', '-H', 'Authorization: Bearer ${API_KEY}']) }))
      }),
    ).pipe(Effect.provide(services())),
  )

  it.live('a user and password inside an argument or an environment value is refused', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('ask')
        denied(yield* refusalOf(kernel, agentOf(local), { server: stdio(['postgres://user:pass@host/db']) }), 'argument')
        denied(yield* refusalOf(kernel, agentOf(local), { server: stdio([], { DATABASE_URL: 'postgres://user:pass@host/db' }) }), 'environment')
      }),
    ).pipe(Effect.provide(services())),
  )

  // A `user:password` after `-u`, `--user` or `--proxy-user` is a key: refused without showing the password. A user name or a value that is not a password stays as it is.
  it.live('an email user with a password after -u or --user is a key: refused, and the password is not shown', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('ask')
        for (const args of [['-u', 'me@x.example:pw123'], ['--user', 'me@x.example:pw123'], ['-ume@x.example:pw123']]) {
          const refusal = denied(yield* refusalOf(kernel, agentOf(local), { server: stdio(args) }), 'argument')
          assert.notInclude(JSON.stringify(refusal), 'pw123', `shown in clear: ${args.join(' ')}`)
        }
      }),
    ).pipe(Effect.provide(services())),
  )

  it.live('an empty user with a password after -u is a key: refused, and the password is not shown', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('ask')
        const refusal = denied(yield* refusalOf(kernel, agentOf(local), { server: stdio(['-u', ':pw123']) }), 'argument')
        assert.notInclude(JSON.stringify(refusal), 'pw123')
      }),
    ).pipe(Effect.provide(services())),
  )

  it.live('a password after --proxy-user is a key: refused, and the password is not shown', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('ask')
        for (const args of [['--proxy-user', 'me:pw123'], ['--proxy-user=me:pw123']]) {
          const refusal = denied(yield* refusalOf(kernel, agentOf(local), { server: stdio(args) }), 'argument')
          assert.notInclude(JSON.stringify(refusal), 'pw123', `shown in clear: ${args.join(' ')}`)
        }
      }),
    ).pipe(Effect.provide(services())),
  )

  it.live('a -u or --user value that is not a user:password passes: a numeric pair, a URL, a variable pair, a container, a script, a user agent', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('ask')
        const cases: ReadonlyArray<readonly [unknown, string]> = [
          [stdio(['-u', '1000:1000']), '1000:1000'],
          [stdio(['-u', 'https://h.example/x']), 'https://h.example/x'],
          [stdio(['-u', '${USER}:${PASS}']), '${USER}:${PASS}'],
          [{ name: 'docs', transport: { _tag: 'Stdio' as const, command: 'docker', args: ['run', '-u', 'node:node', 'img'] } }, 'node:node'],
          [{ name: 'docs', transport: { _tag: 'Stdio' as const, command: 'python3', args: ['-u', 'server.py'] } }, 'server.py'],
          [stdio(['--user-agent', 'a:b']), 'a:b'],
        ]
        for (const [server, text] of cases) {
          const { reason } = asked(yield* refusalOf(kernel, agentOf(local), { server }))
          assert.notInclude(reason, text)
          assert.include(reason, '(hidden)')
        }
      }),
    ).pipe(Effect.provide(services())),
  )

  it.live('a key in the path of an address is refused: a provider prefix (fc-), a UUID, a dotted eyJ token, a key-shaped segment', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('ask')
        for (const segment of ['fc-abcdef0123456789', '123e4567-e89b-12d3-a456-426614174000', 'eyJhbGciOiJI.payload.signature', 'sk-abcdef0123456789'])
          denied(
            yield* refusalOf(kernel, agentOf(local), { server: { name: 'docs', transport: { _tag: 'Http', url: `http://127.0.0.1:9/${segment}/mcp` } } }),
            'address',
          )
      }),
    ).pipe(Effect.provide(services())),
  )

  // Point 4: what must still pass.
  it.live('numbers, true and false, a whole word that is not a credential word, and a key with a URL value pass', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('ask')
        asked(
          yield* refusalOf(kernel, agentOf(local), {
            server: stdio(['--token-limit', '4096', 'AUTH_ENABLED=true', '--author', 'Jane', '--author=Jane', 'KEYCLOAK_URL=https://id.example']),
          }),
        )
      }),
    ).pipe(Effect.provide(services())),
  )
})

describe('review: what a question shows (T)', () => {
  // Point 5: a clear key an earlier person saved is hidden in the question, wherever it sits.
  it.live('enabling a stored server hides a key in an argument and a password in an address, and neither appears in the question', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('ask')
        const key = 'abcdef1234567890'
        const password = 'pw9876secret'
        const stored = stdio(['-e', `API_KEY=${key}`, '--url', `postgres://user:${password}@host/db`])
        yield* withInvocation({ participant: local, scope: {}, correlationId: 'seed' })(kernel.invoke(mcpServersAdd, { server: stored }))
        yield* withInvocation({ participant: local, scope: {}, correlationId: 'off' })(kernel.invoke(mcpServersDisable, { name: 'docs' }))
        const refusal = yield* withInvocation({ participant: agentOf(local), scope: {}, correlationId: 'enable' })(
          kernel.invoke(mcpServersEnable, { name: 'docs' }).pipe(
            Effect.as(undefined),
            // SAFETY: a kernel error is a tagged error; `Refusal` names only the fields the assertions read, and a missing field reads as absent.
            Effect.catch(error => Effect.succeed(error as Refusal)),
          ),
        )
        const card = asked(refusal)
        assert.notInclude(JSON.stringify(refusal), key)
        assert.notInclude(JSON.stringify(refusal), password)
        assert.include(JSON.stringify(card.change?.rows), '(hidden)')
      }),
    ).pipe(Effect.provide(services())),
  )

  // Point 6: values are quoted, so a value cannot imitate the question's own words.
  it.live('an environment value and an address are shown quoted, so a value cannot read as a row of the question', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('ask')
        const card = asked(yield* refusalOf(kernel, agentOf(local), { server: stdio(['run'], { NOTE: 'x; secrets it receives: none' }) }))
        const row = (card.change?.rows ?? []).find(each => each.label === 'Server docs')
        assert.include(row?.after ?? '', '"NOTE"="(hidden)"')
        assert.notInclude(row?.after ?? '', 'x; secrets')
        const web = asked(yield* refusalOf(kernel, agentOf(local), { server: http({}) }))
        assert.include((web.change?.rows ?? []).find(each => each.label === 'Server docs')?.after ?? '', JSON.stringify(docsUrl))
      }),
    ).pipe(Effect.provide(services())),
  )

  // Point 7: invisible characters are escaped; a space other than U+0020 is escaped too.
  it.live('visible escapes control, format, separator, private, unassigned and non-ASCII space characters, and keeps U+0020', () =>
    Effect.scoped(
      Effect.sync(() => {
        assert.include(McpServerAsks.visible('a\u2028b'), '\\u{2028}')
        assert.include(McpServerAsks.visible('a\u2029b'), '\\u{2029}')
        assert.include(McpServerAsks.visible('a\u00a0b'), '\\u{A0}')
        assert.include(McpServerAsks.visible('a\u3000b'), '\\u{3000}')
        assert.include(McpServerAsks.visible('a\u0378b'), '\\u{378}')
        assert.include(McpServerAsks.visible('a\ue000b'), '\\u{E000}')
        assert.strictEqual(McpServerAsks.visible('a b'), 'a b')
      }),
    ).pipe(Effect.provide(services())),
  )

  // Point 8: the "Secrets it receives" row shows the stored server's references too.
  it.live('an enable names the secret the stored server already passes, in the now column', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('ask')
        const tokenServer = http({ Authorization: 'secret:DOCS_TOKEN' })
        yield* withInvocation({ participant: local, scope: {}, correlationId: 'seed' })(kernel.invoke(mcpServersAdd, { server: tokenServer }))
        yield* withInvocation({ participant: local, scope: {}, correlationId: 'off' })(kernel.invoke(mcpServersDisable, { name: 'docs' }))
        const refusal = yield* withInvocation({ participant: agentOf(local), scope: {}, correlationId: 'enable' })(
          kernel.invoke(mcpServersEnable, { name: 'docs' }).pipe(
            Effect.as(undefined),
            // SAFETY: a kernel error is a tagged error; `Refusal` names only the fields the assertions read, and a missing field reads as absent.
            Effect.catch(error => Effect.succeed(error as Refusal)),
          ),
        )
        const card = asked(refusal)
        const secrets = (card.change?.rows ?? []).find(each => each.label === 'Secrets it receives')
        assert.include(secrets?.now ?? '', 'secret:DOCS_TOKEN')
      }),
    ).pipe(Effect.provide(services())),
  )
})

describe('review: a person keeps the rights of main; an agent cannot be given a kept key (T)', () => {
  // Point 13: a person's own add passes before the kept-key check, as on main.
  it.live('a person adds a server that names a kept key: the person decides, nothing is refused', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('ask')
        assert.strictEqual(yield* refusalOf(kernel, local, { server: http({ Authorization: 'secret:SERVER_OWNER' }) }), undefined)
      }),
    ).pipe(Effect.provide(services())),
  )

  it.live('a service that names a kept key is still refused', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('ask')
        denied(
          yield* refusalOf(kernel, { id: 'service:packs', kind: 'service', onBehalfOf: local }, { server: http({ Authorization: 'secret:SERVER_OWNER' }) }),
          'SERVER_OWNER',
        )
      }),
    ).pipe(Effect.provide(services())),
  )

  // Point 14: an unchanged stored server enabled in a full-access turn that a mail started is asked.
  it.live('enabling an unchanged stored server in a full-access turn a mail started asks', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('full-access')
        yield* withInvocation({ participant: local, scope: {}, correlationId: 'seed' })(kernel.invoke(mcpServersAdd, { server: http({}) }))
        yield* withInvocation({ participant: local, scope: {}, correlationId: 'off' })(kernel.invoke(mcpServersDisable, { name: 'docs' }))
        const mailTurn: Participant = { id: 'agent-b', kind: 'agent', onBehalfOf: { id: 'mail:m1', kind: 'automation', onBehalfOf: local } }
        const refusal = yield* withInvocation({ participant: mailTurn, scope: {}, correlationId: 'enable' })(
          kernel.invoke(mcpServersEnable, { name: 'docs' }).pipe(
            Effect.as(undefined),
            // SAFETY: a kernel error is a tagged error; `Refusal` names only the fields the assertions read, and a missing field reads as absent.
            Effect.catch(error => Effect.succeed(error as Refusal)),
          ),
        )
        asked(refusal)
      }),
    ).pipe(Effect.provide(services())),
  )
})

describe('review point 10: a name from sessions.settings.apply is any text, so the judge refuses a name outside the server-name shape', () => {
  it.live('a name with a line break or a fake row is refused before any question and never reaches a title or a row', () =>
    Effect.gen(function* () {
      const kernel = yield* kernelIn('ask')
      const agent: Participant = { id: 'notes-agent', kind: 'agent', onBehalfOf: local }
      const hostile = 'x\nSwitched evil'
      const verdict = yield* withInvocation({ participant: agent, scope: {}, correlationId: 'point-10' })(
        McpServerAsks.judgeServerAdds(() => Effect.succeed(Option.none()), sessionsSettingsApply.id, {
          membersMe: 'members.me',
          threadsGet: 'threads.get',
          approvalsGetMode: 'approvals.getMode',
          turnPerson: 'agent.turn.person',
        })([{ name: hostile, transport: { _tag: 'Stdio', command: 'tool', args: [] } }]),
      ).pipe(Effect.provideService(KernelService, kernel))
      assert.strictEqual(verdict._tag, 'Deny', JSON.stringify(verdict))
      assert.notInclude(verdict._tag === 'Deny' ? verdict.reason : '', hostile)
      assert.notInclude(JSON.stringify(verdict), 'Switched evil')
    }).pipe(Effect.provide(services())),
  )
})
