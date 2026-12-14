import { Effect, Schema } from 'effect'
import type { KernelClient } from '@notrecode/web-plugin/client'

/**
 * A new thread that does not simply run in its folder here (`thread-view-part.ts` `CreateThread`): its own workspace,
 * through the workspace plugin (`workspaces.startThread`), or another machine, through the paired server
 * (`web.serverStart`). Loaded with the first such send, so the page's entry carries none of it.
 */

const decodeStarted = Schema.decodeUnknownEffect(Schema.Struct({ thread: Schema.Struct({ id: Schema.String, title: Schema.String }) }))
const decodeElsewhere = Schema.decodeUnknownEffect(Schema.Struct({ thread: Schema.String, link: Schema.String }))

/** `web.serverStart`'s input, as the page sends it. */
type ServerStart = { server: string; title: string; text: string; project?: string; workspace?: { base?: string } }

/** `workspaces.startThread`'s input, as the page sends it. */
type WorkspaceStart = { title: string; project?: string; base?: string }

export type StartedThread =
  | { readonly _tag: 'here'; readonly threadId: string; readonly title: string }
  | { readonly _tag: 'elsewhere'; readonly threadId: string; readonly link: string }

/** A plain chat's folder, picked once it needs one (`threads.setProject`). */
const setFolder = (client: typeof KernelClient.Service, request: { readonly threadId: string; readonly project: string }) =>
  client.invokeById('threads.setProject', { thread: request.threadId, project: request.project })

/**
 * The thread settings a new thread's composer drafted (its tools), written on it before its first turn, as
 * `notre config set --thread` does.
 */
const settle = (
  client: typeof KernelClient.Service,
  request: { readonly threadId: string; readonly settings: Readonly<Record<string, string>>; readonly correlationId: string },
) =>
  Effect.forEach(
    Object.entries(request.settings),
    ([key, value]) =>
      client.invokeById(
        'config.set',
        { key, value, scope: 'thread', thread: request.threadId },
        request.correlationId === '' ? undefined : { correlationId: request.correlationId },
      ),
    { discard: true },
  )

const startThread = (
  client: typeof KernelClient.Service,
  request: {
    readonly title: string
    readonly text: string
    readonly project: string
    readonly host: string
    readonly workspace: { readonly base: string } | null
    readonly correlationId: string
  },
): Effect.Effect<StartedThread, unknown> => {
  const options = request.correlationId === '' ? undefined : { correlationId: request.correlationId }
  const base = request.workspace === null || request.workspace.base === '' ? undefined : request.workspace.base
  if (request.host !== '') {
    const elsewhere: ServerStart = { server: request.host, title: request.title, text: request.text }
    if (request.project !== '') elsewhere.project = request.project
    if (request.workspace !== null) elsewhere.workspace = base === undefined ? {} : { base }
    return client.invokeById('web.serverStart', elsewhere, options).pipe(
      Effect.flatMap(decodeElsewhere),
      Effect.map(started => ({ _tag: 'elsewhere' as const, threadId: started.thread, link: started.link })),
    )
  }
  const here: WorkspaceStart = { title: request.title }
  if (request.project !== '') here.project = request.project
  if (base !== undefined) here.base = base
  return client.invokeById('workspaces.startThread', here, options).pipe(
    Effect.flatMap(decodeStarted),
    Effect.map(started => ({ _tag: 'here' as const, threadId: started.thread.id, title: started.thread.title })),
  )
}

/** The start chunk's operations, loaded together on the first send that needs one. */
export class ThreadStart {
  static readonly setFolder = setFolder
  static readonly settle = settle
  static readonly startThread = startThread
}
