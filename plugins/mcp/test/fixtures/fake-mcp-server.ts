/**
 * A real MCP server over stdio, built with Effect's McpServer, for the client tests: `echo` (read-only), `add_tool`
 * (registers a tool at runtime, so the server sends `tools/list_changed`) and `bump` (sends `resources/updated` for
 * `fake://counter` to subscribed sessions) `fail` (reports an error result naming its `FAKE_TOKEN`) and `exit` (the process exits before answering). With `FAKE_DOWN_WHEN` set to
 * a path that exists, it exits before answering anything: a server that is down for now. Run with `node fake-mcp-server.ts`.
 */
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Context, Effect, FileSystem, Layer, Schema } from 'effect'
import { McpProtocol, McpSchema, McpServer } from 'effect/ai'

const Args = Schema.Record(Schema.String, Schema.Unknown)
const textResult = (text: string) => new McpSchema.CallToolResult({ content: [McpSchema.TextContent.make({ type: 'text', text })] })
const objectSchema = (properties: Record<string, { readonly type: string }>) => ({ type: 'object' as const, properties, required: Object.keys(properties) })
const stringArg = (payload: Schema.Json, key: string) => {
  const args = Schema.decodeUnknownOption(Args)(payload)
  const value = args._tag === 'Some' ? args.value[key] : undefined
  return typeof value === 'string' ? value : ''
}

const registrations = Layer.effectDiscard(
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer
    let count = 0
    const addTool = (options: {
      readonly name: string
      readonly description: string
      readonly properties: Record<string, { readonly type: string }>
      readonly readOnly?: boolean
      readonly handle: (payload: Schema.Json) => Effect.Effect<McpSchema.CallToolResult>
    }) =>
      server.addTool({
        tool: new McpSchema.Tool({
          name: options.name,
          description: options.description,
          inputSchema: objectSchema(options.properties),
          annotations: McpSchema.ToolAnnotations.make({ readOnlyHint: options.readOnly === true }),
        }),
        annotations: Context.empty(),
        handle: options.handle,
      })
    yield* addTool({
      name: 'echo',
      description: 'Echo the text back',
      properties: { text: { type: 'string' } },
      readOnly: true,
      handle: payload => Effect.succeed(textResult(`echo: ${stringArg(payload, 'text')}`)),
    })
    yield* addTool({
      name: 'add_tool',
      description: 'Register another tool named `name`',
      properties: { name: { type: 'string' } },
      handle: payload =>
        Effect.gen(function* () {
          const name = stringArg(payload, 'name')
          yield* addTool({ name, description: `Late tool ${name}`, properties: {}, readOnly: true, handle: () => Effect.succeed(textResult(`late: ${name}`)) })

          return textResult(`added ${name}`)
        }),
    })
    yield* addTool({
      name: 'bump',
      description: 'Increment the counter resource',
      properties: {},
      handle: () =>
        Effect.gen(function* () {
          count++
          yield* server.notifications['notifications/resources/updated']({ uri: 'fake://counter' })

          return textResult(`count ${count}`)
        }),
    })
    yield* addTool({
      name: 'fail',
      description: 'Report an error as a result; the text names the token this process was given',
      properties: { reason: { type: 'string' } },
      readOnly: true,
      handle: payload =>
        Effect.succeed(
          new McpSchema.CallToolResult({
            isError: true,
            content: [McpSchema.TextContent.make({ type: 'text', text: `${stringArg(payload, 'reason')} (token ${process.env['FAKE_TOKEN'] ?? 'none'})` })],
          }),
        ),
    })
    yield* addTool({
      name: 'exit',
      description: 'Exit the server process without answering',
      properties: {},
      handle: () => Effect.sync(() => process.exit(0)),
    })
    yield* server.addResource({
      resource: new McpSchema.Resource({ uri: 'fake://counter', name: 'counter', mimeType: 'text/plain' }),
      annotations: Context.empty(),
      handle: Effect.sync(() =>
        McpSchema.ReadResourceResult.make({ contents: [McpSchema.TextResourceContents.make({ uri: 'fake://counter', text: String(count) })] }),
      ),
    })
  }),
)

const downWhen = process.env['FAKE_DOWN_WHEN']

NodeRuntime.runMain(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    if (downWhen !== undefined && (yield* fs.exists(downWhen))) return yield* Effect.sync(() => process.exit(3))
    return yield* Layer.launch(McpServer.layerStdio({ name: 'fake', version: '1.0.0', protocols: [McpProtocol.v2025_11_25], registrations }))
  }).pipe(Effect.provide(NodeServices.layer)),
)
