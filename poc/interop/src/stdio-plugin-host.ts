import { type Cause, Deferred, Effect, Queue, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { type Contribution, contribute } from '@notrecode/kernel/contribution'
import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { type AnyOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'

/** JSON-RPC error code the plugin uses for the operation's own typed error; `data` carries the encoded error. */
const domainErrorCode = -32001

const RpcError = Schema.Struct({ code: Schema.Int, message: Schema.String, data: Schema.optionalKey(Schema.Json) })

const RpcResponse = Schema.Struct({
  jsonrpc: Schema.Literal('2.0'),
  id: Schema.Int,
  result: Schema.optionalKey(Schema.Json),
  error: Schema.optionalKey(RpcError),
})
const decodeResponseLine = Schema.decodeUnknownEffect(Schema.fromJsonString(RpcResponse))

const PluginDescription = Schema.Struct({
  plugin: Schema.String,
  version: Schema.String,
  contributions: Schema.Array(Schema.Struct({ operation: Schema.String, phase: Schema.Literals(['impl', 'finalize']), name: Schema.String })),
})
const decodeDescription = Schema.decodeUnknownEffect(PluginDescription)

class StdioRemoteError extends Schema.TaggedError<StdioRemoteError>()('StdioRemoteError', {
  pluginId: Schema.String,
  code: Schema.Int,
  message: Schema.String,
  data: Schema.optionalKey(Schema.Json),
}) {}

export class StdioPluginExited extends Schema.TaggedError<StdioPluginExited>()('StdioPluginExited', {
  pluginId: Schema.String,
  pid: Schema.Int,
}) {}

export class StdioHandshakeFailed extends Schema.TaggedError<StdioHandshakeFailed>()('StdioHandshakeFailed', {
  pluginId: Schema.String,
  message: Schema.String,
}) {}

/** The out-of-process side broke the operation contract. A defect: the caller cannot recover, the plugin author must fix it. */
export class StdioContractViolation extends Schema.TaggedError<StdioContractViolation>()('StdioContractViolation', {
  contribution: Schema.String,
  direction: Schema.Literals(['input', 'output', 'error']),
  message: Schema.String,
}) {}

type CallFailure = StdioRemoteError | StdioPluginExited

export interface StdioConnection {
  readonly pid: number
  readonly call: (request: { readonly method: string; readonly params: Schema.Json }) => Effect.Effect<Schema.Json, CallFailure>
}

export interface StdioCommand {
  readonly pluginId: string
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly env?: Readonly<Record<string, string>>
}

const shutdownGraceMs = 2_000

/** Spawns the plugin process for the lifetime of the current Scope: stdin EOF on close, SIGKILL if it does not exit in time. */
const connectStdio = Effect.fn('stdio-plugin connect')(function* (options: StdioCommand) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const requests = yield* Queue.unbounded<string, Cause.Done>()
  const child = yield* spawner.spawn(
    // `env` is optional in Effect's own option type: absent and `undefined` mean the same there.
    ChildProcess.make(options.command, [...options.args], {
      env: options.env,
      extendEnv: true,
      stdin: Stream.encodeText(Stream.fromQueue(requests)),
      stderr: 'inherit',
    }),
  )
  // Registered after spawn, so it runs before the spawner's own release (which sends SIGTERM straight away).
  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      yield* Queue.end(requests)
      const graceful = yield* Effect.timeoutOption(Effect.exit(child.exitCode), shutdownGraceMs)
      if (graceful._tag === 'None') yield* Effect.ignore(child.kill({ killSignal: 'SIGKILL' }))
    }),
  )
  const pid: number = child.pid
  const pending = new Map<number, Deferred.Deferred<Schema.Json, CallFailure>>()
  let nextId = 1
  let closed = false

  const settle = (line: string) =>
    Effect.gen(function* () {
      const response = yield* decodeResponseLine(line)
      const deferred = pending.get(response.id)
      if (!deferred) return
      pending.delete(response.id)
      if (response.error) {
        const error = response.error
        const fields = { pluginId: options.pluginId, code: error.code, message: error.message }
        yield* Deferred.fail(deferred, error.data === undefined ? new StdioRemoteError(fields) : new StdioRemoteError({ ...fields, data: error.data }))
        return
      }
      yield* Deferred.succeed(deferred, response.result ?? null)
    }).pipe(Effect.catchTag('SchemaError', error => Effect.logWarning(`stdio plugin ${options.pluginId} wrote a non JSON-RPC line`, error.message)))

  const failPending = Effect.suspend(() => {
    closed = true
    const failure = new StdioPluginExited({ pluginId: options.pluginId, pid })
    const waiting = [...pending.values()]
    pending.clear()
    return Effect.forEach(waiting, deferred => Deferred.fail(deferred, failure), { discard: true })
  })

  yield* Stream.splitLines(Stream.decodeText(child.stdout)).pipe(Stream.runForEach(settle), Effect.ignore, Effect.andThen(failPending), Effect.forkScoped)

  const call = (request: { readonly method: string; readonly params: Schema.Json }): Effect.Effect<Schema.Json, CallFailure> =>
    Effect.suspend(() => {
      if (closed) return Effect.fail(new StdioPluginExited({ pluginId: options.pluginId, pid }))
      const id = nextId++
      const deferred = Deferred.makeUnsafe<Schema.Json, CallFailure>()
      pending.set(id, deferred)
      Queue.offerUnsafe(requests, `${JSON.stringify({ jsonrpc: '2.0', id, method: request.method, params: request.params })}\n`)
      return Deferred.await(deferred).pipe(Effect.onInterrupt(() => Effect.sync(() => pending.delete(id))))
    })

  return { pid, call } satisfies StdioConnection
})

const violation = (contribution: string, direction: StdioContractViolation['direction']) => (error: { readonly message: string }) =>
  Effect.die(new StdioContractViolation({ contribution, direction, message: error.message }))

/** Binds one remote contribution to its operation contract; every crossing is encoded or decoded with the operation's Schema. */
const bindRemote = (options: { readonly pluginId: string; readonly connection: StdioConnection; readonly operation: AnyOperation; readonly name: string }) => {
  const operation = options.operation
  const contributionId = `${options.pluginId}/${options.name}`
  const encodeInput = Schema.encodeUnknownEffect(Schema.toCodecJson(operation.input))
  const outputCodec = Schema.toCodecJson(operation.output)
  const encodeOutput = Schema.encodeUnknownEffect(outputCodec)
  const decodeOutput = Schema.decodeUnknownEffect(outputCodec)
  const decodeError = operation.error ? Schema.decodeUnknownEffect(Schema.toCodecJson(operation.error)) : undefined

  const fromRemote = (failure: CallFailure) => {
    if (failure._tag === 'StdioRemoteError' && failure.code === domainErrorCode && decodeError)
      return decodeError(failure.data).pipe(Effect.matchEffect({ onFailure: violation(contributionId, 'error'), onSuccess: Effect.fail }))
    return Effect.die(failure)
  }

  return (payload: { readonly input: unknown; readonly output?: unknown }) =>
    Effect.gen(function* () {
      const input = yield* encodeInput(payload.input).pipe(Effect.catch(violation(contributionId, 'input')))
      const output = payload.output === undefined ? undefined : yield* encodeOutput(payload.output).pipe(Effect.catch(violation(contributionId, 'output')))
      const invocation = yield* CurrentInvocation
      const requested = {
        contribution: options.name,
        input,
        invocation: {
          participant: { id: invocation.participant.id, kind: invocation.participant.kind },
          scope: { ...invocation.scope },
          correlationId: invocation.correlationId,
        },
      }
      const params: Schema.Json = output === undefined ? requested : { ...requested, output }
      const result = yield* options.connection.call({ method: 'invoke', params }).pipe(Effect.catch(fromRemote))
      return yield* decodeOutput(result).pipe(Effect.catch(violation(contributionId, 'output')))
    })
}

export interface StdioPluginOptions<R> {
  readonly id: string
  readonly version: string
  /** Resolves the command when a generation sets up, so it may need services (a `Path` to locate a script). */
  readonly process: Effect.Effect<Omit<StdioCommand, 'pluginId'>, never, R>
  /** Contracts the plugin may contribute to. A contribution to anything else fails setup. */
  readonly contracts: ReadonlyArray<AnyOperation>
  /** Lets tests and tooling see which process serves a generation. */
  readonly onConnected?: (connection: StdioConnection) => void
}

/**
 * A plugin whose contributions live in another process. Setup spawns the process inside the plugin scope and asks it what it
 * contributes, so `kernel.reload` gets make-before-break for free: the next generation spawns its own process, and the old one
 * receives EOF only after its generation drains. The `ChildProcessSpawner` comes from the services the kernel was created with.
 */
export const stdioPlugin = <R>(options: StdioPluginOptions<R>) =>
  definePlugin({
    id: options.id,
    version: options.version,
    setup: Effect.gen(function* () {
      const connection = yield* connectStdio({ pluginId: options.id, ...(yield* options.process) })
      const handshakeFailed = (message: string) => new StdioHandshakeFailed({ pluginId: options.id, message })
      const description = yield* connection.call({ method: 'describe', params: {} }).pipe(
        Effect.flatMap(decodeDescription),
        Effect.mapError(error => handshakeFailed(`describe failed: ${error.message}`)),
        Effect.withSpan('stdio-plugin handshake', { attributes: { pluginId: options.id } }),
      )
      const contracts = new Map(options.contracts.map(operation => [operation.id, operation]))
      const contributions = yield* Effect.forEach(description.contributions, (entry): Effect.Effect<Contribution, StdioHandshakeFailed> => {
        const operation = contracts.get(entry.operation)
        if (!operation)
          return Effect.fail(handshakeFailed(`contributes to ${entry.operation}, which is not in its contracts; add the contract or remove the contribution`))
        if (operation.kind === 'stream' || operation.kind === 'subscription')
          return Effect.fail(handshakeFailed(`${entry.operation} is a ${operation.kind}; stdio plugins only serve unary operations in this PoC`))
        const remote = bindRemote({ pluginId: options.id, connection, operation, name: entry.name })
        return Effect.succeed(
          entry.phase === 'impl'
            ? contribute(operation).impl({ name: entry.name, run: input => remote({ input }) })
            : contribute(operation).finalize({ name: entry.name, map: (output, input) => remote({ input, output }) }),
        )
      })

      options.onConnected?.(connection)
      return contributions
    }),
  })
