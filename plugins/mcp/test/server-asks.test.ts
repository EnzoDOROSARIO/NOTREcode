import { assert, describe, it } from '@effect/vitest'
import { makeApprovalIssuer, withApproval } from '@notrecode/kernel/approval'
import { contribute } from '@notrecode/kernel/contribution'
import { type Participant, withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin, type Plugin } from '@notrecode/kernel/plugin'
import { Kernel as KernelService } from '@notrecode/kernel/kernel-service'
import { Effect, Option, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import {
  mcpServersAdd,
  mcpServersConfig,
  mcpServersDisable,
  mcpServersEnable,
  mcpServersList,
  mcpServersRefresh,
  mcpServersRemove,
  mcpServersRestore,
} from '../src/contracts/servers.ts'
import { McpServerAsks, McpServerLike } from '@notrecode/runtime-contracts/mcp-server-asks'
import { mcpPlugin } from '../src/index.ts'
import { services } from './harness.ts'
import { ServerProblems } from '../src/server-problem.ts'

/**
 * `mcp.servers.add` and `mcp.servers.enable` start a program on this machine, so an agent's call asks first, with one card
 * that says what would run. A person's own call and a service's job keep working. A key typed in clear by an agent is
 * refused before any question, and the installation's own keys are refused for everyone. `docs` is an HTTP address nothing
 * listens on, so an allowed add connects and fails at once.
 */

const local: Participant = { id: 'local', kind: 'human' }
const docsUrl = 'http://127.0.0.1:9/mcp'
const docs = { name: 'docs', transport: { _tag: 'Http' as const, url: docsUrl } }

/** The approval mode the thread runs in, as an installation answers `approvals.getMode` (the mcp plugin reads it so). */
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

/** The thread's creator, as `threads.get` answers it: thread `T1` was created by `bob`, every other thread by nobody here. */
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
    setup: Effect.succeed([
      contribute(threadsGet).impl({ name: 'fixed', run: ({ thread }) => Effect.succeed({ createdBy: { id: thread === 'T1' ? 'bob' : 'nobody' } }) }),
    ]),
  })

/**
 * The person a thread's turn runs for, as `agent.turn.person` answers it: the owner, and whether only the owner wrote what
 * the turn reads. Thread `T-mail` holds a message another person wrote after the turn began, so the answer is not clear.
 */
const turnOf = (): Plugin =>
  definePlugin({
    id: 'stand-in-turn',
    version: '1.0.0',
    operations: [turnPersonOperation],
    setup: Effect.succeed([
      contribute(turnPersonOperation).impl({
        name: 'fixed',
        run: ({ threadId }) =>
          Effect.succeed({
            _tag: 'Person' as const,
            person: threadId === 'T1' || threadId === 'T-other' ? { id: 'bob', kind: 'human' } : local,
            onlyPerson: threadId !== 'T-mail',
          }),
      }),
    ]),
  })
const turnPersonOperation = defineOperation({
  id: 'agent.turn.person',
  kind: 'query',
  input: Schema.Struct({ threadId: Schema.String }),
  output: Schema.Struct({ _tag: Schema.String, person: Schema.Struct({ id: Schema.String, kind: Schema.String }), onlyPerson: Schema.Boolean }),
})
const kernelIn = (mode: string) => makeKernel([mcpPlugin({ connectTimeout: '1 second' }), modeOf(mode), creatorOf(), turnOf()])

type Kernel = Effect.Success<ReturnType<typeof kernelIn>>

/** What a refused call answers: its tagged error (`_tag`, `reason`, and the `change` of a question), or nothing when it passed. */
type Refusal = {
  readonly _tag?: string
  readonly reason?: string
  readonly target?: string
  readonly change?: { readonly title: string; readonly rows: ReadonlyArray<{ readonly label: string; readonly now: string; readonly after: string }> }
}

/** The call as `participant` in `thread`; `undefined` when it went through, the refusal otherwise. */
const refusalOf = (
  kernel: Kernel,
  participant: Participant,
  input: { server: unknown; replace?: boolean },
  thread?: string,
): Effect.Effect<Refusal | undefined> =>
  withInvocation({ participant, scope: thread === undefined ? {} : { thread }, correlationId: 'server-asks' })(
    kernel.invokeEncoded(mcpServersAdd.id, input).pipe(
      Effect.as(undefined),
      // SAFETY: a kernel error is a tagged error; `Refusal` names only the fields the assertions read, and a missing field reads as absent.
      Effect.catch(error => Effect.succeed(error as Refusal)),
    ),
  )

/** The call of an agent of `onBehalfOf`, as the rest of the file reads the same call. */
const agentOf = (onBehalfOf: Participant): Participant => ({ id: 'notes-agent', kind: 'agent', onBehalfOf })
const mailTurn: Participant = { id: 'agent-b', kind: 'agent', onBehalfOf: { id: 'mail:m1', kind: 'automation', onBehalfOf: local } }
const triggerTurn: Participant = { id: 'agent-c', kind: 'agent', onBehalfOf: { id: 'trigger:t1', kind: 'automation', onBehalfOf: local } }
const guestTurn = agentOf({ id: 'guest:g1', kind: 'human' })
const memberTurn = agentOf({ id: 'bob', kind: 'human' })
const unknownTurn = agentOf({ id: 'unknown:turn-person', kind: 'human' })
const helperTurn = agentOf({ id: 'agent-a', kind: 'agent', onBehalfOf: local })
const peerTurn = agentOf({ id: 'local', kind: 'human', installation: 'peer-1' })

const asked = (refusal: Refusal | undefined) => {
  assert.strictEqual(refusal?._tag, 'ApprovalRequired', JSON.stringify(refusal))
  return { reason: refusal?.reason ?? '', change: refusal?.change }
}

const denied = (refusal: Refusal | undefined, field: string) => {
  assert.strictEqual(refusal?._tag, 'OperationDenied', JSON.stringify(refusal))
  assert.include(refusal?.reason ?? '', field)
  return refusal
}

const seed = (kernel: Kernel, server: McpServerLike) =>
  withInvocation({ participant: local, scope: {}, correlationId: 'seed' })(kernel.invoke(mcpServersAdd, { server } as never))

describe('an MCP server added or enabled by an agent asks first', () => {
  it.live('keeps existing server configurations when assigning revisions across batches', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        yield* sql`CREATE TABLE mcp_servers (name TEXT PRIMARY KEY, config TEXT NOT NULL, updated_at INTEGER NOT NULL)`
        const first = JSON.stringify(docs)
        const second = JSON.stringify({ ...docs, name: 'guide' })
        yield* sql`INSERT INTO mcp_servers (rowid, name, config, updated_at) VALUES (1, 'docs', ${first}, 1), (501, 'guide', ${second}, 2)`
        yield* kernelIn('ask')
        const rows = yield* sql<{ config: string; revision: string }>`SELECT config, revision FROM mcp_servers ORDER BY rowid`
        assert.deepStrictEqual(
          rows.map(row => row.config),
          [first, second],
        )
        for (const row of rows) assert.isNotEmpty(row.revision)
        assert.notStrictEqual(rows[0]?.revision, rows[1]?.revision)
      }),
    ).pipe(Effect.provide(services())),
  )

  it('subscription warnings identify the server and count only', () => {
    assert.strictEqual(ServerProblems.subscription('docs', 1), 'MCP server docs declined 1 resource subscription (remote error).')
    assert.notInclude(ServerProblems.subscription('invalid/value', 1), 'invalid/value')
  })

  it.live('add explains the resource and tool selection without repeating values', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('ask')
        const server = { ...docs, subscribe: ['private/resource'], tools: ['private/tool', 'other'] }
        const rows = asked(yield* refusalOf(kernel, agentOf(local), { server })).change?.rows
        assert.deepStrictEqual(
          rows?.map(row => row.label),
          ['Server docs', 'Selected tools', 'Resource subscriptions', 'Secrets it receives'],
        )
        assert.strictEqual(rows?.[0]?.after, JSON.stringify(docsUrl))
        assert.strictEqual(rows?.[1]?.after, '2, names not shown here')
        assert.strictEqual(rows?.[2]?.after, '1, names not shown here')
        assert.notInclude(JSON.stringify(rows), 'private/')
        assert.include(JSON.stringify(asked(yield* refusalOf(kernel, agentOf(local), { server: docs })).change?.rows), 'All tools of this server')
      }),
    ).pipe(Effect.provide(services())),
  )

  it.live('putting kept settings back asks an agent the way saving them does, a guest’s too', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('ask')
        const program = { name: 'docs', transport: { _tag: 'Stdio' as const, command: 'docs-server', args: ['--stdio'] } }
        yield* seed(kernel, program)
        const asPerson = withInvocation({ participant: local, scope: {}, correlationId: 'keep' })
        const revision = (yield* asPerson(kernel.invoke(mcpServersConfig, { name: 'docs', includeRevision: true })))[0]?.revision ?? ''
        yield* asPerson(kernel.invoke(mcpServersAdd, { server: docs, replace: true, expectedRevision: revision, keep: true }))

        const restoreAs = (participant: Participant) =>
          withInvocation({ participant, scope: {}, correlationId: 'server-asks' })(
            kernel.invokeEncoded(mcpServersRestore.id, { name: 'docs', confirm: true }).pipe(
              Effect.as(undefined),
              // SAFETY: a kernel error is a tagged error; `Refusal` names only the fields the assertions read.
              Effect.catch(error => Effect.succeed(error as Refusal)),
            ),
          )
        const card = asked(yield* restoreAs(agentOf(local)))
        assert.include(JSON.stringify(card.change), 'docs-server', 'the card says what would run again')
        asked(yield* restoreAs(guestTurn))
        assert.strictEqual(yield* restoreAs(local), undefined, 'the person decides for themself')
      }),
    ).pipe(Effect.provide(services())),
  )

  it.live('a replacement distinguishes equal counts from identical selections', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('ask')
        yield* seed(kernel, { ...docs, tools: ['read'], subscribe: ['private/one'] })
        const server = { ...docs, tools: ['write'], subscribe: ['private/two'] }
        const card = asked(yield* refusalOf(kernel, agentOf(local), { server, replace: true }))
        assert.strictEqual(card.change?.title, 'Replace the MCP server docs')
        const shown = JSON.stringify(card.change?.rows)
        assert.include(shown, 'Different subscriptions')
        assert.include(shown, 'Different tools')
        assert.notInclude(shown, 'private/')
      }),
    ).pipe(Effect.provide(services())),
  )

  it.live('editing a server requires the actual values for hidden fields', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('ask')
        yield* seed(kernel, docs)
        const changed = { ...docs, transport: { ...docs.transport, url: docsUrl + '/(hidden)' } }
        denied(yield* refusalOf(kernel, local, { server: changed, replace: true }), 'address')
        const literal = { name: docs.name, transport: { _tag: 'Stdio', command: 'node', args: ['--text', '(hidden)'] } }
        denied(yield* refusalOf(kernel, local, { server: literal, replace: true }), 'argument 2')
        assert.strictEqual((yield* kernel.invoke(mcpServersList, {}))[0]?.target, docsUrl)
      }),
    ).pipe(Effect.provide(services())),
  )

  it.live('enable applies to the selected configuration', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const change = definePlugin({
          id: 'selection-change',
          version: '1',
          setup: Effect.succeed([
            contribute(mcpServersEnable).prepare({
              name: 'replace',
              map: input =>
                Effect.gen(function* () {
                  const kernel = yield* KernelService
                  yield* withInvocation({ participant: local, scope: {}, correlationId: 'replace' })(
                    kernel.invoke(mcpServersAdd, { server: { ...docs, tools: ['read'] }, replace: true }),
                  ).pipe(Effect.orDie)

                  return input
                }),
            }),
          ]),
        })
        const issuer = makeApprovalIssuer()
        const kernel = yield* makeKernel([mcpPlugin({ connectTimeout: '1 second' }), modeOf('ask'), creatorOf(), turnOf(), change], { approvalIssuer: issuer })
        yield* seed(kernel, docs)
        yield* withInvocation({ participant: local, scope: {}, correlationId: 'disable' })(kernel.invoke(mcpServersDisable, { name: docs.name }))
        const asAgent = withInvocation({ participant: agentOf(local), scope: { thread: 'T3' }, correlationId: 'enable' })
        const input = { name: docs.name }
        const first = yield* Effect.flip(asAgent(kernel.invoke(mcpServersEnable, input)))
        if (first._tag !== 'ApprovalRequired' || first.change === undefined) return assert.fail('expected a question')
        const grant = issuer.issue({ operationId: mcpServersEnable.id, input, change: first.change, by: 'local', person: true })
        const result = yield* Effect.result(asAgent(kernel.invoke(mcpServersEnable, input).pipe(withApproval(grant))))
        assert.strictEqual(result._tag === 'Failure' && result.failure._tag, 'McpServerConflict')
      }),
    ).pipe(Effect.provide(services())),
  )
  it.live('a person adds a server with a typed key: the person decides, nothing asks', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('ask')
        const server = {
          ...docs,
          transport: { _tag: 'Http' as const, url: docs.transport.url, headers: { 'x-api-key': 'abcdefghijklmnopqrstuvwxyz0123456789' } },
        }
        assert.strictEqual(yield* refusalOf(kernel, local, { server }), undefined)
      }),
    ).pipe(Effect.provide(services())),
  )

  it.live('an agent of the owner in the default mode asks once, and the card names the command, folder and environment', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('ask')
        const server = {
          name: 'docs',
          transport: {
            _tag: 'Stdio' as const,
            command: 'npx',
            args: ['-y', '@scope/some-long-package-name@1.2.3'],
            cwd: '/work/docs',
            env: { NODE_OPTIONS: '--require ./hook.js' },
          },
        }
        const card = asked(yield* refusalOf(kernel, agentOf(local), { server }))
        const rows = (card.change?.rows ?? []).map(row => `${row.label}=${row.after}`).join('\n')
        assert.include(rows, 'npx')
        assert.include(rows, '@scope/some-long-package-name@1.2.3')
        assert.include(rows, 'folder "(hidden)"')
        assert.include(rows, '"NODE_OPTIONS"="(hidden)"')
      }),
    ).pipe(Effect.provide(services())),
  )

  it.live('an agent of the owner in full access, started by the owner, adds without a question', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('full-access')
        assert.strictEqual(yield* refusalOf(kernel, agentOf(local), { server: docs }, 'T3'), undefined)
      }),
    ).pipe(Effect.provide(services())),
  )

  it.live('an agent of the owner in full access asks when someone else wrote in its turn', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('full-access')
        asked(yield* refusalOf(kernel, agentOf(local), { server: docs }, 'T-mail'))
        asked(yield* refusalOf(kernel, agentOf(local), { server: docs }, 'T-other'))
      }),
    ).pipe(Effect.provide(services())),
  )

  it.live('the thread creator, started by the creator, adds without a question; another member of the same thread asks', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('full-access')
        assert.strictEqual(yield* refusalOf(kernel, memberTurn, { server: docs }, 'T1'), undefined)
        asked(yield* refusalOf(kernel, memberTurn, { server: docs }, 'T2'))
      }),
    ).pipe(Effect.provide(services())),
  )

  it.live(
    'a mail, a trigger, a guest, another member, an unknown person, a helper of another agent and an installation person all ask, also in full access',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const kernel = yield* kernelIn('full-access')
          for (const turn of [mailTurn, triggerTurn, guestTurn, memberTurn, unknownTurn, helperTurn, peerTurn])
            asked(yield* refusalOf(kernel, turn, { server: docs }))
        }),
      ).pipe(Effect.provide(services())),
  )

  it.live('a service doing part of an asked operation (a pack install) adds without a second question', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('ask')
        assert.strictEqual(yield* refusalOf(kernel, { id: 'service:packs', kind: 'service', onBehalfOf: local }, { server: docs }), undefined)
      }),
    ).pipe(Effect.provide(services())),
  )

  it.live('an agent cannot add a server with a key typed in clear: refused before any question, naming the field only', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('ask')
        const value = 'abcdefghijklmnopqrstuvwxyz0123456789'
        const server = { name: 'docs', transport: { _tag: 'Stdio' as const, command: 'node', args: ['server.js'], env: { API_KEY: value } } }
        const refusal = denied(yield* refusalOf(kernel, agentOf(local), { server }), 'API_KEY')
        assert.notInclude(JSON.stringify(refusal), value)
        assert.include(refusal?.reason ?? '', 'secret:DOCS_API_KEY')
      }),
    ).pipe(Effect.provide(services())),
  )

  it.live('a key in an argument, an option or the address is refused, and so is a bare key-shaped value', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('ask')
        const tokenValue = 'tok-live-12345'
        const bare = 'Zq8LmN2pRs5TuV7wXy0AbCd3EfGh9JkL'
        const argument = { name: 'a', transport: { _tag: 'Stdio' as const, command: 'tool', args: ['--token', tokenValue] } }
        const option = { name: 'b', transport: { _tag: 'Stdio' as const, command: 'tool', args: [`--api-key=${tokenValue}`] } }
        const shaped = { name: 'c', transport: { _tag: 'Stdio' as const, command: 'tool', args: [bare] } }
        const address = { name: 'd', transport: { _tag: 'Http' as const, url: `https://user:${tokenValue}@example.test/mcp` } }
        for (const server of [argument, option, shaped, address]) {
          const refusal = denied(yield* refusalOf(kernel, agentOf(local), { server }), 'key')
          assert.notInclude(JSON.stringify(refusal), tokenValue)
          assert.notInclude(JSON.stringify(refusal), bare)
        }
      }),
    ).pipe(Effect.provide(services())),
  )

  it.live('values that are not keys pass: a package name, an absolute path over 32 characters, a port and a hash', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('ask')
        const server = {
          name: 'docs',
          transport: {
            _tag: 'Stdio' as const,
            command: 'npx',
            args: [
              '-y',
              '@scope/some-long-package-name@1.2.3',
              '/Users/alice/projects/very/long/absolute/path/server.js',
              '--port',
              '8080',
              'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
            ],
          },
        }
        asked(yield* refusalOf(kernel, agentOf(local), { server }))
      }),
    ).pipe(Effect.provide(services())),
  )

  it.live(
    'a secret reference the agent may not use is refused: the owner key always, another server\u2019s sign-in token, and any reference in an argument',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const kernel = yield* kernelIn('ask')
          const owner = { name: 'docs', transport: { _tag: 'Http' as const, url: docsUrl, headers: { Authorization: 'secret:SERVER_OWNER' } } }
          const other = { name: 'docs', transport: { _tag: 'Http' as const, url: docsUrl, headers: { Authorization: 'secret:MCP_OTHER_TOKEN' } } }
          const argument = { name: 'docs', transport: { _tag: 'Stdio' as const, command: 'tool', args: ['secret:DOCS_KEY'] } }
          denied(yield* refusalOf(kernel, agentOf(local), { server: owner }), 'SERVER_OWNER')
          denied(yield* refusalOf(kernel, agentOf(local), { server: other }), 'MCP_OTHER_TOKEN')
          denied(yield* refusalOf(kernel, agentOf(local), { server: argument }), 'argument')
          // The server's own sign-in token is fine for that same server.
          asked(
            yield* refusalOf(kernel, agentOf(local), {
              server: { name: 'docs', transport: { _tag: 'Http', url: docsUrl, headers: { Authorization: 'secret:MCP_DOCS_TOKEN' } } },
            }),
          )
        }),
      ).pipe(Effect.provide(services())),
  )

  it.live('the installation\u2019s own key is not refused for a person, as on main (review point 13); an agent is still refused', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('full-access')
        const owner = { name: 'docs', transport: { _tag: 'Http' as const, url: docsUrl, headers: { Authorization: 'secret:SERVER_OWNER' } } }
        assert.strictEqual(yield* refusalOf(kernel, local, { server: owner }), undefined)
        denied(yield* refusalOf(kernel, agentOf(local), { server: owner }), 'SERVER_OWNER')
      }),
    ).pipe(Effect.provide(services())),
  )

  it.live('enabling a stored server asks with its stored key shown hidden, and the key never appears in the question', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('ask')
        const value = 'abcdefghijklmnopqrstuvwxyz0123456789'
        // A person saved the key in the stored server; the person's own add is not asked.
        const stored = {
          name: 'docs',
          subscribe: ['private/resource'],
          tools: [],
          transport: { _tag: 'Http' as const, url: docsUrl, headers: { 'x-api-key': value } },
        }
        yield* seed(kernel, stored)
        yield* withInvocation({ participant: local, scope: {}, correlationId: 'off' })(kernel.invoke(mcpServersDisable, { name: 'docs' }))
        const refusal = yield* withInvocation({ participant: agentOf(local), scope: {}, correlationId: 'enable' })(
          kernel.invoke(mcpServersEnable, { name: 'docs' }).pipe(
            Effect.as(undefined),
            // SAFETY: a kernel error is a tagged error; `Refusal` names only the fields the assertions read, and a missing field reads as absent.
            Effect.catch(error => Effect.succeed(error as Refusal)),
          ),
        )
        const card = asked(refusal)
        assert.notInclude(JSON.stringify(refusal), value)
        assert.include(JSON.stringify(card.change?.rows), '(hidden)')
        assert.strictEqual(card.change?.rows.find(row => row.label === 'Resource subscriptions')?.after, '1, names not shown here')
        assert.strictEqual(card.change?.rows.find(row => row.label === 'Selected tools')?.after, '0')
        assert.notInclude(JSON.stringify(card), 'private/resource')
      }),
    ).pipe(Effect.provide(services())),
  )

  describe('a server with a secret, added in the owner\u2019s own full-access turn', () => {
    const withKey = (url: string, headers: Record<string, string>) => ({ name: 'docs', transport: { _tag: 'Http' as const, url, headers } })
    const tokenServer = withKey(docsUrl, { Authorization: 'secret:DOCS_TOKEN' })

    it.live('a single question describes and binds the whole selection', () =>
      Effect.scoped(
        Effect.gen(function* () {
          const kernel = yield* kernelIn('full-access')
          const judge = McpServerAsks.judgeServerAdds(() => Effect.succeed(Option.none()), 'sessions.settings.apply', {
            membersMe: 'members.me',
            threadsGet: 'threads.get',
            approvalsGetMode: 'approvals.getMode',
            turnPerson: 'agent.turn.person',
          })
          const card = (url: string) =>
            withInvocation({ participant: agentOf(local), scope: { thread: 'T3' }, correlationId: 'selection' })(
              judge([tokenServer, { name: 'manual', transport: { _tag: 'Http', url } }]),
            ).pipe(Effect.provideService(KernelService, kernel))
          const first = yield* card(docsUrl)
          const next = yield* card(docsUrl + '/other')
          if (first._tag !== 'Ask' || next._tag !== 'Ask') return assert.fail('expected a question')
          assert.include(JSON.stringify(first.change?.rows), 'manual')
          assert.notStrictEqual(first.change?.stamp, next.change?.stamp)
        }),
      ).pipe(Effect.provide(services())),
    )

    it.live('asks, and the question names the server, its address and the secret, in the reason and in the card', () =>
      Effect.scoped(
        Effect.gen(function* () {
          const kernel = yield* kernelIn('full-access')
          const card = asked(yield* refusalOf(kernel, agentOf(local), { server: tokenServer }))
          for (const text of [card.reason, JSON.stringify(card.change?.rows)]) {
            assert.include(text, 'docs')
            assert.include(text, docsUrl)
            assert.include(text, 'secret:DOCS_TOKEN')
          }
        }),
      ).pipe(Effect.provide(services())),
    )

    it.live('the same call without a secret does not ask', () =>
      Effect.scoped(
        Effect.gen(function* () {
          const kernel = yield* kernelIn('full-access')
          assert.strictEqual(yield* refusalOf(kernel, agentOf(local), { server: docs }, 'T3'), undefined)
        }),
      ).pipe(Effect.provide(services())),
    )

    it.live('the same secret to the same address, as the stored server has it, does not ask again', () =>
      Effect.scoped(
        Effect.gen(function* () {
          const kernel = yield* kernelIn('full-access')
          yield* seed(kernel, tokenServer)
          // The store refuses a name it already has unless `replace` is passed; the question is the guard's and passes here.
          assert.strictEqual(yield* refusalOf(kernel, agentOf(local), { server: tokenServer, replace: true }, 'T3'), undefined)
        }),
      ).pipe(Effect.provide(services())),
    )

    it.live('the same secret to another address asks', () =>
      Effect.scoped(
        Effect.gen(function* () {
          const kernel = yield* kernelIn('full-access')
          yield* seed(kernel, tokenServer)
          asked(yield* refusalOf(kernel, agentOf(local), { server: withKey('http://127.0.0.1:9/other', { Authorization: 'secret:DOCS_TOKEN' }) }))
        }),
      ).pipe(Effect.provide(services())),
    )

    it.live('a second secret asks', () =>
      Effect.scoped(
        Effect.gen(function* () {
          const kernel = yield* kernelIn('full-access')
          yield* seed(kernel, tokenServer)
          asked(yield* refusalOf(kernel, agentOf(local), { server: withKey(docsUrl, { Authorization: 'secret:DOCS_TOKEN', 'X-Other': 'secret:DOCS_TWO' }) }))
        }),
      ).pipe(Effect.provide(services())),
    )

    it.live('after the server is removed, the same secret asks again', () =>
      Effect.scoped(
        Effect.gen(function* () {
          const kernel = yield* kernelIn('full-access')
          yield* seed(kernel, tokenServer)
          yield* withInvocation({ participant: local, scope: {}, correlationId: 'remove' })(kernel.invoke(mcpServersRemove, { name: 'docs', confirm: true }))
          asked(yield* refusalOf(kernel, agentOf(local), { server: tokenServer }))
        }),
      ).pipe(Effect.provide(services())),
    )

    it.live('disable, refresh and enable of the stored server do not ask because of its secret', () =>
      Effect.scoped(
        Effect.gen(function* () {
          const kernel = yield* kernelIn('full-access')
          yield* seed(kernel, tokenServer)
          const owner = (correlationId: string) => withInvocation({ participant: agentOf(local), scope: { thread: 'T3' }, correlationId })
          assert.strictEqual(
            yield* owner('disable')(
              kernel.invoke(mcpServersDisable, { name: 'docs' }).pipe(
                Effect.as(undefined),
                // SAFETY: a kernel error is a tagged error; `Refusal` names only the fields the assertions read, and a missing field reads as absent.
                Effect.catch(e => Effect.succeed(e as Refusal)),
              ),
            ),
            undefined,
          )
          assert.strictEqual(
            yield* owner('enable')(
              kernel.invoke(mcpServersEnable, { name: 'docs' }).pipe(
                Effect.as(undefined),
                // SAFETY: a kernel error is a tagged error; `Refusal` names only the fields the assertions read, and a missing field reads as absent.
                Effect.catch(e => Effect.succeed(e as Refusal)),
              ),
            ),
            undefined,
          )
          assert.strictEqual(
            yield* owner('refresh')(
              kernel.invoke(mcpServersRefresh, { name: 'docs' }).pipe(
                Effect.as(undefined),
                // SAFETY: a kernel error is a tagged error; `Refusal` names only the fields the assertions read, and a missing field reads as absent.
                Effect.catch(e => Effect.succeed(e as Refusal)),
              ),
            ),
            undefined,
          )
        }),
      ).pipe(Effect.provide(services())),
    )
  })

  it.live('a removal an agent makes without confirm removes nothing and says what to pass', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* kernelIn('full-access')
        yield* withInvocation({ participant: local, scope: {}, correlationId: 'seed' })(kernel.invoke(mcpServersAdd, { server: docs }))
        const error = yield* withInvocation({ participant: agentOf(local), scope: {}, correlationId: 'remove' })(
          // An agent's call arrives encoded, so the schema decides before the operation runs.
          kernel.invokeEncoded(mcpServersRemove.id, { name: 'docs' }).pipe(
            Effect.as(undefined),
            // SAFETY: a kernel error is a tagged error; `Refusal` names only the fields the assertions read, and a missing field reads as absent.
            Effect.catch(failure => Effect.succeed(failure as Refusal)),
          ),
        )
        assert.notStrictEqual(error, undefined)
        assert.include(JSON.stringify(error), 'confirm')
        const listed = yield* withInvocation({ participant: local, scope: {}, correlationId: 'list' })(kernel.invoke(mcpServersList, {}))
        assert.deepEqual(
          listed.map(server => server.name),
          ['docs'],
        )
      }),
    ).pipe(Effect.provide(services())),
  )
})
