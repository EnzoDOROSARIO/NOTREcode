import * as NodeServices from '@effect/platform-node/NodeServices'
import { type Invocation, type KernelShape, makeKernel, withInvocation } from '@maocode/kernel'
import { makeMembersPlugin } from '@maocode/members'
import { makeParticipantsPlugin } from '@maocode/participants'
import { node } from '@maocode/storage-sqlite/node'
import { threadsPlugin } from '@maocode/threads'
import { type MessagePart, messagesSend, threadsCreate } from '@maocode/threads/contracts'
import { webAppPlugin, webRedeem } from '@maocode/web-app'
import { Effect, Exit, FileSystem, Layer, Path, Schema } from 'effect'
import type { SqlClient } from 'effect/sql'
import { type InvitesPluginOptions, invitesCreate, invitesList, invitesRevoke, makeInvitesPlugin } from '../src/index.ts'

/**
 * A real database, real threads, members, participants and web-app: the plugins an invitation actually composes. The
 * origin is passed explicitly (a tailnet name), because no config or serving plugin is booted here: the tests decide who
 * may invite, what a redeemed guest reaches, and what a revoke removes, against the same code the runtime loads.
 */

const temporaryFile = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  return path.join(yield* fs.makeTempDirectoryScoped(), 'invites.db')
}).pipe(Effect.provide(NodeServices.layer))

/** A fresh SQLite file per test. */
export const database = Layer.unwrap(Effect.map(temporaryFile, filename => node({ filename })))

export const as = (id: string): Invocation => ({ participant: { id, kind: 'human' }, scope: {}, correlationId: `corr-${id}` })

/** `root` owns the installation (the configured local participant); `mac` reaches it with a server token. */
export const root = as('root')
export const mac = as('mac')
export const alice = as('alice')

const text = (value: string): MessagePart => ({ _tag: 'Text', text: value })

export const origin = 'https://mates.tail1234.ts.net:7340'

/** The plugins an invitation needs: threads, the member rule, guest profiles and the browser link, then invites. */
export const invitesKernel = (options: InvitesPluginOptions = {}) =>
  makeKernel([
    threadsPlugin,
    makeParticipantsPlugin(),
    makeMembersPlugin({ owners: ['root'] }),
    webAppPlugin(),
    makeInvitesPlugin({ ttlSeconds: 3_600, auditEvents: 50, ...options }),
  ])

/** The same installation without web-app: the row and the grant exist, minting and ending sessions cannot. */
export const invitesKernelWithoutWebApp = () =>
  makeKernel([threadsPlugin, makeParticipantsPlugin(), makeMembersPlugin({ owners: ['root'] }), makeInvitesPlugin({ ttlSeconds: 3_600 })])

/** The same installation without members: nothing can grant or check an invitation. */
export const invitesKernelWithoutMembers = () => makeKernel([threadsPlugin, makeParticipantsPlugin(), webAppPlugin(), makeInvitesPlugin({ ttlSeconds: 3_600 })])

export const createThread = (kernel: KernelShape, who: Invocation, title = 'Fix login') => kernel.invoke(threadsCreate, { title }).pipe(withInvocation(who))

export const send = (kernel: KernelShape, thread: string, who: Invocation, value = 'hello') =>
  kernel.invoke(messagesSend, { thread, parts: [text(value)] }).pipe(withInvocation(who))

/** The request an `invites.create` call carries, mutable so the optional fields are added only when the test sets them. */
type InviteRequest = { -readonly [K in keyof typeof invitesCreate.input.Type]: (typeof invitesCreate.input.Type)[K] }

export interface CreateInviteInput {
  readonly thread: string
  readonly role?: 'viewer' | 'member'
  readonly target?: 'person' | 'anyone'
  readonly name?: string
  readonly maxUses?: number
  readonly ttlSeconds?: number
  readonly approve?: boolean
  readonly origin?: string
}

export const createInvite = (kernel: KernelShape, who: Invocation, input: CreateInviteInput, withOrigin = true) => {
  const request: InviteRequest = {
    thread: input.thread,
    role: input.role ?? 'member',
    target: input.target ?? 'person',
  }
  if (input.name !== undefined) request.name = input.name
  if (input.maxUses !== undefined) request.maxUses = input.maxUses
  if (input.ttlSeconds !== undefined) request.ttlSeconds = input.ttlSeconds
  if (input.approve !== undefined) request.approve = input.approve
  if (input.origin !== undefined) request.origin = input.origin
  else if (withOrigin) request.origin = origin
  return kernel.invoke(invitesCreate, request).pipe(withInvocation(who))
}

export const listInvites = (kernel: KernelShape, who: Invocation, thread: string) => kernel.invoke(invitesList, { thread }).pipe(withInvocation(who))

export const revokeInvite = (kernel: KernelShape, who: Invocation, id: string) => kernel.invoke(invitesRevoke, { id, confirm: true }).pipe(withInvocation(who))

/** The code a browser sends back: it lives in the fragment, next to the thread the invitation names. */
const codeOf = (link: string): string => {
  const marker = '#login='
  const at = link.indexOf(marker)
  return at === -1 ? '' : link.slice(at + marker.length)
}

export const redeem = (kernel: KernelShape, link: string) => kernel.invoke(webRedeem, { code: codeOf(link), address: '203.0.113.9', userAgent: 'test-browser' })

/** This plugin's internal reads, called as the owner so the transport exposure does not enter the test. */
export const guestSessions = (kernel: KernelShape, id: string) =>
  kernel.invokeEncoded('web.guestSessions', { prefix: `guest:${id}` }).pipe(
    withInvocation(root),
    Effect.flatMap(
      Schema.decodeUnknownEffect(
        Schema.Struct({
          sessions: Schema.Array(
            Schema.Struct({ participant: Schema.Struct({ id: Schema.String }), createdAt: Schema.Number, revokedAt: Schema.NullOr(Schema.Number) }),
          ),
        }),
      ),
    ),
  )

/** The grant patterns a thread holds: what `threads.share` left behind, and what `threads.unshare` removed. */
export const grants = (kernel: KernelShape, who: Invocation, thread: string) =>
  kernel
    .invokeEncoded('threads.access', { thread })
    .pipe(
      withInvocation(who),
      Effect.flatMap(Schema.decodeUnknownEffect(Schema.Struct({ grants: Schema.Array(Schema.Struct({ participant: Schema.String })) }))),
    )

/** The failure behind an `Exit`, as text, for asserting the reason and the hint the user sees. */
export const failureText = (exit: Exit.Exit<unknown, unknown>): string => {
  if (Exit.isSuccess(exit)) throw new Error('expected a refusal, the call succeeded')
  return JSON.stringify(exit.cause)
}

export const reasonOf = (text: string): string => {
  const match = /"reason":"([^"]+)"/u.exec(text)
  return match?.[1] ?? ''
}

export const tables = (sql: SqlClient.SqlClient) =>
  Effect.map(sql<{ readonly name: string }>`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`, rows => rows.map(row => row.name))

/** Rows in one table; the table must exist (web-app migrates at setup, invites on its first call). */
export const countOf = (sql: SqlClient.SqlClient, table: string) =>
  Effect.map(sql<{ readonly n: number }>`SELECT COUNT(*) AS n FROM ${sql.literal(table)}`, rows => rows[0]?.n ?? -1)
