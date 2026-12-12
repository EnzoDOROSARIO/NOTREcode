import { type Cause, Deferred, Effect, Queue, Schema, Stream } from 'effect'
import { McpClient, McpClientError, type McpProtocol, McpSchema } from 'effect/ai'
import { type ChildProcess, ChildProcessSpawner } from 'effect/process'

type JsonRpcResponse = McpSchema.JsonRpcResponse
type JsonRpcNotification = McpSchema.JsonRpcNotification
type RequestId = string | number

/** A raw request's params: the JSON object a caller builds (`{ uri }` for `resources/subscribe`). */
const JsonObject = Schema.Record(Schema.String, Schema.Json)
type JsonObject = typeof JsonObject.Type

const transportTypeId = '~effect/ai/McpClient/Transport'

const decodeMessage = Schema.decodeUnknownEffect(Schema.fromJsonString(McpSchema.JsonRpcMessage))

const clientError = (description: string) => new McpClientError.McpClientError({ reason: new McpClientError.TransportError({ description }) })

const isRequest = (message: McpSchema.JsonRpcMessage): message is McpSchema.JsonRpcRequest => 'method' in message && 'id' in message

interface StdioTransport {
  readonly transport: McpClient.Transport
  /** Server-to-client notifications (`notifications/tools/list_changed`, `notifications/resources/updated`, …), in arrival order. */
  readonly notifications: Queue.Dequeue<JsonRpcNotification>
  /** A raw request outside the typed client (`resources/subscribe`). */
  readonly request: (method: string, params: JsonObject) => Effect.Effect<JsonRpcResponse, McpClientError.McpClientError>
  /** Completes with the reason once the server's output closed (it exited) or the transport was shut down. */
  readonly closed: Effect.Effect<string>
}

/**
 * Newline-delimited JSON-RPC over a child process, like `McpClient.stdio`, but server notifications are kept instead
 * of dropped: Effect's client ignores them, and list changes and resource updates are what the harness reacts to.
 */
export const stdioTransport = Effect.fn('mcp stdio connect')(function* (options: {
  readonly command: ChildProcess.Command
  readonly protocol: McpProtocol.ProtocolAdapter<McpClient.ProtocolVersion>
}) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const process = yield* spawner.spawn(options.command).pipe(Effect.mapError(error => clientError(`cannot spawn the MCP server: ${error.message}`)))
  const pending = new Map<RequestId, Deferred.Deferred<JsonRpcResponse, McpClientError.McpClientError>>()
  const closed = yield* Deferred.make<never, McpClientError.McpClientError>()
  // Requests wait for the server's stdin (backpressure); notifications keep the newest 256, since a reader that stalls on
  // them would also stall the responses behind them.
  const input = yield* Queue.bounded<string, Cause.Done>(256)
  const notifications = yield* Queue.sliding<JsonRpcNotification>(256)
  let nextRawId = 1

  const write = (message: McpSchema.JsonRpcMessage) =>
    Effect.flatMap(Deferred.isDone(closed), done => (done ? Deferred.await(closed) : Effect.asVoid(Queue.offer(input, `${JSON.stringify(message)}\n`))))

  const receive = (line: string) =>
    Effect.gen(function* () {
      const message = yield* decodeMessage(line).pipe(Effect.option)
      if (message._tag === 'None') return
      const value = message.value
      if (isRequest(value)) {
        // The client advertises no capabilities, so the only server request it answers is `ping`.
        const reply: JsonRpcResponse =
          value.method === 'ping'
            ? { jsonrpc: '2.0', id: value.id, result: {} }
            : { jsonrpc: '2.0', id: value.id, error: { code: McpSchema.METHOD_NOT_FOUND_ERROR_CODE, message: `Method not found: ${value.method}` } }
        return yield* write(reply)
      }
      if ('method' in value) return yield* Queue.offer(notifications, { jsonrpc: '2.0', method: value.method, params: value.params })
      if (value.id === undefined || value.id === null) return
      const waiting = pending.get(value.id)
      if (waiting !== undefined) yield* Deferred.succeed(waiting, value)
    })

  yield* Stream.fromQueue(input).pipe(Stream.encodeText, Stream.run(process.stdin), Effect.ignore, Effect.forkScoped)
  yield* Stream.runDrain(process.stderr).pipe(Effect.ignore, Effect.forkScoped)
  yield* process.stdout.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.filter(line => line.trim() !== ''),
    Stream.runForEach(receive),
    Effect.ignore,
    Effect.andThen(Deferred.fail(closed, clientError('the MCP server closed its output; it may have exited (check its command)'))),
    Effect.forkScoped,
  )
  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      yield* Deferred.fail(closed, new McpClientError.McpClientError({ reason: new McpClientError.ClosedError({ description: 'MCP transport closed' }) }))
      yield* Queue.end(input)
      const exited = yield* process.exitCode.pipe(Effect.timeoutOption('2 seconds'), Effect.option)
      if (exited._tag === 'None' || exited.value._tag === 'None')
        yield* process.kill({ killSignal: 'SIGTERM', forceKillAfter: '2 seconds' }).pipe(Effect.ignore)
    }),
  )

  const exchange = (message: McpSchema.JsonRpcRequest) =>
    Effect.gen(function* () {
      const response = yield* Deferred.make<JsonRpcResponse, McpClientError.McpClientError>()
      pending.set(message.id, response)
      return yield* write(message).pipe(
        Effect.andThen(Deferred.await(response)),
        Effect.raceFirst(Deferred.await(closed)),
        Effect.ensuring(Effect.sync(() => pending.delete(message.id))),
      )
    })

  const transport: McpClient.Transport = {
    [transportTypeId]: transportTypeId,
    protocol: options.protocol,
    isCallable: () => true,
    notify: message => write(message),
    request: message => exchange(message),
  }
  return {
    transport,
    notifications,
    request: (method, params) => exchange({ jsonrpc: '2.0', id: `notrecode-${nextRawId++}`, method, params }),
    closed: Deferred.await(closed).pipe(
      Effect.flip,
      Effect.map(error => error.message),
    ),
  } satisfies StdioTransport
})
