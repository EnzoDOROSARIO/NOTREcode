import { type AnyOperation, isUnaryOperation, Kernel } from '@maocode/kernel'
import { Effect, Option, Schema } from 'effect'
import { type Exposure, type ResourceDescriptor, type ToolDescriptor, toolsExposed, type ToolsListInput } from './contracts.ts'

/**
 * What the harness offers out of the box: reads of its own state, starting a thread and posting to it (what a remote
 * MCP caller needs to drive work), and the live lists as resources. Operations that are not loaded are skipped.
 */
export const defaultExposures: ReadonlyArray<Exposure> = [
  ...['runtime.info', 'threads.list', 'threads.get', 'threads.search', 'messages.list', 'runs.list', 'runs.get', 'inbox.list', 'inbox.counts'].map(
    (operation): Exposure => ({ _tag: 'Tool', operation }),
  ),
  ...['tools.list', 'tools.search', 'mcp.servers.list', 'events.recent'].map((operation): Exposure => ({ _tag: 'Tool', operation })),
  { _tag: 'Tool', operation: 'threads.create' },
  { _tag: 'Tool', operation: 'messages.send' },
  {
    _tag: 'Resource',
    uri: 'maocode://threads',
    name: 'threads',
    description: 'Threads, most recently updated first.',
    read: 'threads.list',
    watch: 'threads.watch',
  },
  { _tag: 'Resource', uri: 'maocode://runs', name: 'runs', description: 'Durable runs and their states.', read: 'runs.list', watch: 'runs.watch' },
  {
    _tag: 'Resource',
    uri: 'maocode://inbox',
    name: 'inbox',
    description: "The caller's attention inbox: approvals, failures, finished runs and mentions.",
    read: 'inbox.list',
    watch: 'inbox.watch',
  },
  {
    _tag: 'Resource',
    uri: 'maocode://events',
    name: 'events',
    description: 'Recent harness events (MCP notifications, plugin events).',
    read: 'events.recent',
    watch: 'events.watch',
  },
]

const toJson = Schema.decodeUnknownOption(Schema.Json)

/** A JSON Schema 2020-12 document for one codec, shaped exactly like `mao ops describe` prints it. */
export const jsonSchemaOf = (codec: Schema.Top): Schema.Json => {
  const document = Schema.toJsonSchemaDocument(codec)
  const definitions = Object.keys(document.definitions).length === 0 ? {} : { $defs: document.definitions }
  return Option.getOrElse(toJson({ $schema: 'https://json-schema.org/draft/2020-12/schema', ...document.schema, ...definitions }), () => ({}))
}

const matches = (pattern: string, id: string) => (pattern.endsWith('.*') ? id.startsWith(pattern.slice(0, -1)) : pattern === id)

const describeTool = (operation: AnyOperation, exposure: Extract<Exposure, { _tag: 'Tool' }> | undefined): ToolDescriptor | undefined => {
  if (!isUnaryOperation(operation)) return undefined
  const kind = operation.kind === 'query' ? 'query' : 'mutation'
  return {
    operation: operation.id,
    kind,
    ...(exposure?.title === undefined ? {} : { title: exposure.title }),
    description: operation.description ?? operation.id,
    readOnly: exposure?.readOnly ?? kind === 'query',
    destructive: exposure?.destructive ?? false,
    inputSchema: jsonSchemaOf(operation.input),
    outputSchema: jsonSchemaOf(operation.output),
  }
}

/** `tools.list`: the marked exposures (plus `include`), resolved against the operations this generation serves. */
export const listTools = (input: ToolsListInput) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const registry = new Map((yield* kernel.operations).map(operation => [operation.id, operation]))
    const marked = yield* kernel.invoke(toolsExposed, {})
    const excluded = (id: string) => (input.exclude ?? []).some(pattern => matches(pattern, id))
    const wanted = (id: string) => (input.operations === undefined || input.operations.includes(id)) && !excluded(id)
    const markedTools = new Map(marked.flatMap(entry => (entry._tag === 'Tool' ? [[entry.operation, entry] as const] : [])))
    const ids =
      input.scope === 'all'
        ? [...registry.keys()]
        : [...markedTools.keys(), ...[...registry.keys()].filter(id => (input.include ?? []).some(pattern => matches(pattern, id)))]
    const tools = [...new Set(ids)]
      .filter(wanted)
      .sort()
      .flatMap(id => {
        const operation = registry.get(id)
        const described = operation === undefined ? undefined : describeTool(operation, markedTools.get(id))
        return described === undefined ? [] : [described]
      })
    const resources = marked.flatMap((entry): ReadonlyArray<ResourceDescriptor> => {
      if (entry._tag !== 'Resource') return []
      const read = registry.get(entry.read)
      if (read === undefined || !isUnaryOperation(read) || excluded(entry.read)) return []
      const watch = entry.watch === undefined ? undefined : registry.get(entry.watch)
      return [
        {
          uri: entry.uri,
          name: entry.name,
          description: entry.description ?? read.description ?? entry.name,
          read: entry.read,
          readInput: entry.readInput ?? {},
          watch: watch === undefined || watch.kind !== 'subscription' ? null : watch.id,
          watchInput: entry.watchInput ?? {},
        },
      ]
    })
    return { tools, resources }
  })
