/* oxlint-disable antislop/no-conditional-empty-object-spread, antislop/no-unknown-parameters, antislop/no-unsafe-dictionary-type, antislop/require-safety-comment-for-type-assertion -- poc/ is evidence, not product code: this spike is throwaway measurement code, and the rules it breaks police product boundaries (typed external payloads, injected services, no argv passthrough) that a proof of concept deliberately does not have yet. */
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Deferred, Effect, Queue, Ref, Schema, Stream } from 'effect'

/**
 * A minimal Model Context Protocol client over stdio, which is how an agent actually reaches Playwright MCP and Chrome
 * DevTools MCP: newline-delimited JSON-RPC, `initialize`, then `tools/call`. It measures the bytes a server hands back,
 * so the table compares representations instead of wire formats.
 *
 * Only what the spike calls is implemented: one process per server, one request in flight per id, text and image
 * content counted, everything else passed through untouched.
 */

export class McpFailure extends Schema.TaggedError<McpFailure>()('McpFailure', {
  server: Schema.String,
  reason: Schema.String,
}) {
  override get message() {
    return `mcp ${this.server}: ${this.reason}`
  }
}

interface McpContent {
  readonly type: string
  readonly text: string
  /** Base64 bytes an image content part carries, decoded length estimated as 3/4 of the base64 length. */
  readonly bytes: number
}

interface McpToolResult {
  readonly text: string
  readonly isError: boolean
  readonly imageBytes: number
}

interface McpTool {
  readonly name: string
  readonly description: string
}

interface RpcResponse {
  readonly id?: number
  readonly result?: unknown
  readonly error?: { readonly message?: string }
}

const message = (value: unknown) => `${JSON.stringify(value)}\n`

/** The content parts of a `tools/call` result, as text plus the size of any image it carries. */
const readContent = (result: unknown): McpToolResult => {
  const record = result as { content?: ReadonlyArray<McpContent>; isError?: boolean } | undefined
  const parts = record?.content ?? []
  const text = parts
    .filter(part => part.type === 'text')
    .map(part => part.text)
    .join('\n')
  const imageBytes = parts.filter(part => part.type === 'image').reduce((total, part) => total + Math.floor((part.text.length * 3) / 4), 0)
  return { text, isError: record?.isError === true, imageBytes }
}

export interface McpClient {
  readonly name: string
  readonly tools: Effect.Effect<ReadonlyArray<McpTool>, McpFailure>
  readonly call: (tool: string, args: Record<string, unknown>) => Effect.Effect<McpToolResult, McpFailure>
  readonly callRaw: (method: string, params: Record<string, unknown>) => Effect.Effect<unknown, McpFailure>
  readonly stderr: Effect.Effect<string>
  /** The server process, so a teardown can be proven rather than trusted. */
  readonly child: ChildProcessSpawner.ChildProcessHandle
}

/**
 * Starts a server and completes its `initialize` handshake. The returned client lives in the enclosing scope: leaving it
 * kills the process group, which is how the spike proves a layer leaves nothing behind.
 */
export const startMcp = (options: {
  readonly name: string
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly cwd?: string
  readonly env?: Record<string, string>
}) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const child = yield* spawner.spawn(
      ChildProcess.make(options.command, [...options.args], {
        ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
        ...(options.env === undefined ? {} : { env: options.env }),
        extendEnv: true,
        stdin: 'pipe',
        stdout: 'pipe',
        stderr: 'pipe',
        forceKillAfter: '2 seconds',
      }),
    )
    const pending = yield* Ref.make(new Map<number, Deferred.Deferred<unknown, McpFailure>>())
    const nextId = yield* Ref.make(1)
    const stderrChunks = yield* Ref.make<Array<string>>([])
    const failure = (reason: string) => McpFailure.make({ server: options.name, reason })

    /** One writer owns stdin for the life of the server: a per-message `Stream.run` would close the pipe after the first. */
    const outgoing = yield* Queue.unbounded<Uint8Array>()
    yield* Stream.fromQueue(outgoing).pipe(Stream.run(child.stdin), Effect.forkScoped)

    const write = (payload: unknown) =>
      Queue.offer(outgoing, new TextEncoder().encode(message(payload))).pipe(Effect.mapError(error => failure(`write failed: ${String(error).slice(0, 200)}`)))

    const dispatch = (line: string) =>
      Effect.gen(function* () {
        const trimmed = line.trim()
        if (trimmed.length === 0 || !trimmed.startsWith('{')) return
        const parsed = yield* Effect.sync(() => {
          try {
            return JSON.parse(trimmed) as RpcResponse
          } catch {
            return undefined
          }
        })
        if (parsed === undefined || typeof parsed.id !== 'number') return
        const id = parsed.id
        const waiting = yield* Ref.get(pending)
        const deferred = waiting.get(id)
        if (deferred === undefined) return
        yield* Ref.update(pending, map => {
          const next = new Map(map)
          next.delete(id)
          return next
        })
        if (parsed.error !== undefined) {
          yield* Deferred.fail(deferred, failure(parsed.error.message ?? 'rpc error'))
        } else {
          yield* Deferred.succeed(deferred, parsed.result)
        }
      }).pipe(Effect.orDie)

    yield* child.stdout.pipe(Stream.decodeText(), Stream.splitLines, Stream.runForEach(dispatch), Effect.forkScoped)
    yield* child.stderr.pipe(
      Stream.decodeText(),
      Stream.runForEach(chunk => Ref.update(stderrChunks, chunks => [...chunks, chunk])),
      Effect.forkScoped,
    )

    const request = (method: string, params: Record<string, unknown>, label: string) =>
      Effect.gen(function* () {
        const id = yield* Ref.updateAndGet(nextId, value => value + 1)
        const deferred = yield* Deferred.make<unknown, McpFailure>()
        yield* Ref.update(pending, map => new Map(map).set(id, deferred))
        yield* write({ jsonrpc: '2.0', id, method, params })
        return yield* Deferred.await(deferred).pipe(
          Effect.timeout('120 seconds'),
          Effect.mapError(error => failure(`${label}: ${String(error).slice(0, 300)}`)),
        )
      })

    yield* request(
      'initialize',
      {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'e-browser-spike', version: '0.0.0' },
      },
      'initialize',
    )
    yield* write({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} })

    const callRaw = (method: string, params: Record<string, unknown>) => request(method, params, method)

    const tools = request('tools/list', {}, 'tools/list').pipe(
      Effect.map(raw => {
        const listed = (raw as { tools?: ReadonlyArray<{ name: string; description?: string }> } | undefined)?.tools ?? []
        return listed.map(tool => ({ name: tool.name, description: tool.description ?? '' }))
      }),
    )

    const call = (tool: string, args: Record<string, unknown>) => callRaw('tools/call', { name: tool, arguments: args }).pipe(Effect.map(readContent))

    return {
      name: options.name,
      tools,
      call,
      callRaw,
      stderr: Ref.get(stderrChunks).pipe(Effect.map(chunks => chunks.join(''))),
      child,
    } satisfies McpClient
  })
