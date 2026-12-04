import { defineOperation } from '@maocode/kernel'
import { Schema } from 'effect'

/**
 * The servers this installation signs into: listed by name, opened with a link the paired server mints, and asked for
 * the folders and start options the new-thread page shows. Signing a browser in to this server is `web-auth`'s.
 */

const Millis = Schema.Int

const Bounded = (max: number) => Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(max))

/** Why a call about a paired server failed, with the next step: pair it again, start it, or fix the name. */
export class WebServerFailure extends Schema.TaggedError<WebServerFailure>()('WebServerFailure', {
  message: Schema.String,
  hint: Schema.String,
}) {}

export const webServers = defineOperation({
  id: 'web.servers',
  kind: 'query',
  description: 'The servers this installation can sign into, by name: their URLs, never their tokens. Read-only.',
  input: Schema.Struct({}),
  output: Schema.Struct({ servers: Schema.Array(Schema.Struct({ name: Schema.String, url: Schema.String })) }),
  error: WebServerFailure,
})

export const webOpen = defineOperation({
  id: 'web.open',
  kind: 'mutation',
  description:
    'Ask a configured server to mint a login link and return it, so the browser can navigate there. The stored token never leaves the server. Runs only when the user asked.',
  input: Schema.Struct({ server: Bounded(80) }),
  output: Schema.Struct({ link: Schema.String, expiresAt: Millis }),
  error: WebServerFailure,
})

/**
 * What the new-thread page may ask a paired server through `web.serverInvoke`: its folders and what a thread there can
 * start from, nothing else. A thread is started there with `web.serverStart`, which is one use case, not a passthrough.
 */
const serverInvokeOperations = [
  'runtime.info',
  'projects.list',
  'projects.browse',
  'projects.add',
  'workspaces.startOptions',
  'workspaces.startDefault',
] as const

export const webServerInvoke = defineOperation({
  id: 'web.serverInvoke',
  kind: 'mutation',
  description: `Call one operation on a paired server (\`web.servers\`) with the token this installation keeps for it, for the new-thread page's start bar: ${serverInvokeOperations.join(', ')}. The token never leaves this server. Runs only when the user asked.`,
  input: Schema.Struct({
    server: Bounded(80).annotate({ description: 'A paired server’s name, as web.servers lists it.' }),
    operation: Schema.Literals(serverInvokeOperations).annotate({ description: 'The operation to call there.' }),
    input: Schema.Json.annotate({ description: 'Its input, as that server’s contract takes it.' }),
  }),
  output: Schema.Json,
  error: WebServerFailure,
})

export const webServerStart = defineOperation({
  id: 'web.serverStart',
  kind: 'mutation',
  description:
    'Start a thread on a paired server: create it there (in its own new workspace when `workspace` is given), post the first message, run its default agent, and return the link that opens the thread there, signed in. The token never leaves this server. Runs only when the user asked.',
  input: Schema.Struct({
    server: Bounded(80).annotate({ description: 'A paired server’s name, as web.servers lists it.' }),
    title: Bounded(200).annotate({ description: 'The thread title.' }),
    text: Schema.String.check(Schema.isMaxLength(100_000)).annotate({ description: 'The first message.' }),
    project: Schema.optionalKey(Bounded(4096)).annotate({ description: 'A folder on that server; omitted runs in its own folder.' }),
    workspace: Schema.optionalKey(
      Schema.Struct({ base: Schema.optionalKey(Bounded(200)).annotate({ description: 'The bookmark or branch to start from.' }) }),
    ).annotate({ description: 'Give the thread its own new workspace of the folder there.' }),
  }),
  output: Schema.Struct({
    /** The thread id on that server. */
    thread: Schema.String,
    /** `<origin>/?thread=<id>#login=<code>`: opens the thread there, signed in, once. */
    link: Schema.String,
  }),
  error: WebServerFailure,
})

export const operations = [webServers, webOpen, webServerInvoke, webServerStart] as const
