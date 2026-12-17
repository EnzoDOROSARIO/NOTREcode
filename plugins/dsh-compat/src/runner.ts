/* oxlint-disable notrecode/no-module-state -- the DSH plugin runner is its own child process, never imported by a reloaded server */
/**
 * The child program that runs one DSH/Cordis plugin, unmodified, for notrecode. It embeds the plugin's own copy of real
 * Cordis (`@deepseek-ai/cordis` from the plugin's `node_modules`), provides the Cordis services notrecode can stand in for
 * (`tools`, `settings`, `connection`, `commands`, `systemPrompt`), applies the plugin, and then speaks the language
 * host's JSON-lines protocol 1 (`@notrecode/language-host`): its tools become operations, its tool guards `admit`
 * contributions, its events `events.publish` callbacks. The language host spawns it confined (Seatbelt on macOS, empty
 * environment), so the DSH plugin runs isolated like every other third-party plugin.
 *
 * `--describe` prints one `report` line instead (what the plugin registered, what it waits for) and exits: what
 * `dsh.inspect` and `dsh.import` show the user before anything is installed.
 *
 * No Effect and no `node:*` imports here: the process starts before any runtime exists, and only reads its spec (JSON
 * import attributes), stdin and argv.
 */
import { DshNaming } from './naming.ts'

type Json = null | boolean | number | string | ReadonlyArray<Json> | { readonly [key: string]: Json }
/** A JSON object a DSH plugin hands over or receives; its keys come from the plugin, so it stays open. */
interface JsonObject {
  readonly [key: string]: Json
}

interface RunnerSpec {
  readonly plugin: { readonly id: string; readonly version: string }
  readonly package: { readonly name: string; readonly version: string; readonly root: string }
  readonly module: string
  readonly cordis: string
  readonly entry: string | null
  readonly config: JsonObject
  readonly guardOperations: ReadonlyArray<string>
  readonly forwardEvents: boolean
  readonly typert: string | null
}

/** What DSH hands a tool as its execution context: the call's identity, its abort signal and DSH's own turn hooks. */
interface DshToolExecution {
  readonly id: string
  readonly name: string
  readonly arguments: Json
  readonly signal: AbortSignal
  readonly deferContext: () => void
  readonly concludeTurn: () => void
}

/** A registration a DSH plugin makes on a Cordis service (`commands.register`, `systemPrompt.section`): DSH reads its `name`. */
interface NamedRegistration {
  readonly name?: string
}

/** What a DSH tool's `execute` answers with: a JSON value, or nothing when the tool answers nothing. */
type DshToolResult = Json | undefined

interface DshTool {
  readonly name: string
  readonly description?: string
  readonly parameters?: JsonObject
  readonly output?: { readonly schema?: JsonObject }
  readonly execute: (args: Json, exec: DshToolExecution) => Promise<DshToolResult>
}

/** A guard's answer: a reason, alone or as `{ reason }`, denies the call; `undefined` admits it. */
type DshDenial = string | { readonly reason?: string } | null | undefined

type DshGuard = (execution: { readonly name: string; readonly arguments: unknown; readonly id: string }) => DshDenial

const provided: ReadonlyArray<string> = ['tools', 'settings', 'connection', 'commands', 'systemPrompt']

/** What a plugin hands the runner is untyped: one JSON-ish object, read per field where it is used. */
const isRecord = (value: unknown): value is JsonObject => typeof value === 'object' && value !== null && !Array.isArray(value)

/** What the runner writes: protocol 1 frames (`@notrecode/language-host` `PluginFrame`) and the `--describe` report. */
type Frame =
  | { readonly t: 'hello' | 'report'; readonly [key: string]: Json }
  | { readonly t: 'result'; readonly id: number; readonly value: unknown }
  | { readonly t: 'error'; readonly id: number; readonly error: unknown }
  | { readonly t: 'fault'; readonly id: number; readonly message: string; readonly hint: string }
  | { readonly t: 'call'; readonly id: number; readonly run: number; readonly operation: string; readonly input: unknown }

/** A settled call before its id is attached. */
type Settled = DistributiveOmit<Extract<Frame, { readonly id: number }>, 'id'>
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

const write = (frame: Frame) => {
  process.stdout.write(`${JSON.stringify(frame)}\n`)
}

// A DSH plugin may log to stdout; that channel carries protocol frames, so its console goes to stderr.
for (const level of ['log', 'info', 'debug'] as const) console[level] = (...values: Array<unknown>) => console.error(...values)

const fileUrl = (path: string) => new URL(`file://${path}`).href

const toJson = (value: unknown): Json => {
  if (value === undefined) return null
  try {
    const text = JSON.stringify(value)
    // oxlint-disable-next-line notrecode/no-direct-json-parse -- a round trip, not a decode: this child imports no modules (it starts before any runtime).
    return text === undefined ? null : JSON.parse(text)
  } catch {
    return String(value)
  }
}

const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))

const args = process.argv.slice(2)
const describing = args.includes('--describe')
const specPath = args.find(arg => !arg.startsWith('--')) ?? 'dsh.json'
const spec: RunnerSpec = (await import(fileUrl(specPath.startsWith('/') ? specPath : `${process.cwd()}/${specPath}`), { with: { type: 'json' } })).default

/** The services a DSH plugin asks Cordis to inject, split by whether it needs them. */
type InjectedServices = {
  readonly required: ReadonlyArray<string>
  readonly optional: ReadonlyArray<string>
}

/** Parses Cordis `inject`: a list of names, or `{ required, optional }`, or `{ name: { required } }`. */
const parseInject = (inject: Json): InjectedServices => {
  if (Array.isArray(inject)) return { required: inject.map(String), optional: [] }
  if (!isRecord(inject)) return { required: [], optional: [] }
  if (Array.isArray(inject.required) || Array.isArray(inject.optional))
    return {
      required: (Array.isArray(inject.required) ? inject.required : []).map(String),
      optional: (Array.isArray(inject.optional) ? inject.optional : []).map(String),
    }
  const entries = Object.entries(inject)
  const optional = (value: Json) => isRecord(value) && value['required'] === false
  return {
    required: entries.filter(([, value]) => !optional(value)).map(([name]) => name),
    optional: entries.filter(([, value]) => optional(value)).map(([name]) => name),
  }
}

const tools: Array<DshTool> = []
const guards: Array<DshGuard> = []
const commands: Array<string> = []
const prompts: Array<string> = []
const connectionCalls = new Set<string>()
const listened = new Set<string>()
const emitted = new Set<string>()
const asked = new Set<string>()
let settingsValue: JsonObject = spec.config
let settingsRevision = 1

/** The invoke a forwarded event belongs to: the most recent call still running (events outside any call are dropped). */
const running: Array<number> = []
let nextCallId = 0

const forwardEvent = (name: string, payload: ReadonlyArray<unknown>) => {
  const run = running.at(-1)
  if (describing || !spec.forwardEvents || run === undefined) return
  nextCallId += 1
  write({ t: 'call', id: nextCallId, run, operation: 'events.publish', input: { source: `dsh/${spec.package.name}`, type: name, data: toJson(payload) } })
}

const nameOf = (value: NamedRegistration, fallback: string) => (typeof value.name === 'string' ? value.name : fallback)

const loaded = await (async () => {
  const cordis = await import(fileUrl(spec.cordis))
  const module = await import(fileUrl(spec.module))
  if (typeof module.apply !== 'function')
    return {
      module,
      root: undefined,
      state: 'unsupported' as const,
      error: 'the package exports no Cordis apply function: it is a library other DSH plugins import (jj-cli, git-cli), not a Host plugin',
    }
  const root = new cordis.Context()
  root.provide('tools', {
    register: (tool: DshTool) => {
      tools.push(tool)
      return () => {}
    },
    guard: (guard: DshGuard) => {
      guards.push(guard)
      return () => {}
    },
  })
  const namespace = spec.entry ?? spec.package.name
  root.provide('settings', {
    describe: () => [{ ns: namespace, value: structuredClone(settingsValue), revision: settingsRevision }],
    configure: () => () => {},
    update: (ns: string, patch: JsonObject) => {
      if (ns !== namespace)
        throw new Error(
          `settings namespace ${ns} is not this plugin's (${namespace}): write its own namespace, or fix the Loader row id in its cordis.patch.yml`,
        )
      settingsValue = { ...settingsValue, ...patch }
      settingsRevision += 1
      root.emit('settings/document-updated', ns, settingsRevision)
      return { revision: settingsRevision }
    },
    replace: (ns: string, value: JsonObject) => {
      if (ns !== namespace)
        throw new Error(
          `settings namespace ${ns} is not this plugin's (${namespace}): write its own namespace, or fix the Loader row id in its cordis.patch.yml`,
        )
      settingsValue = value
      settingsRevision += 1
      root.emit('settings/document-updated', ns, settingsRevision)
      return { revision: settingsRevision }
    },
  })
  root.provide(
    'connection',
    new Proxy(
      {},
      {
        get: (_, key) => {
          if (typeof key === 'symbol') return undefined
          connectionCalls.add(key)
          return () => () => {}
        },
      },
    ),
  )
  root.provide('commands', {
    register: (command: NamedRegistration) => {
      commands.push(nameOf(command, 'command'))
      return () => {}
    },
  })
  root.provide('systemPrompt', {
    section: (section: NamedRegistration) => {
      prompts.push(nameOf(section, 'section'))
      return () => {}
    },
    context: (context: NamedRegistration) => {
      prompts.push(nameOf(context, 'context'))
      return () => {}
    },
  })
  const events = root.events
  const emit = events.emit
  events.emit = function (this: typeof events, ...values: Array<unknown>) {
    const [first, second, ...rest] = values
    const named = typeof first === 'string' ? { name: first, payload: [second, ...rest] } : { name: String(second), payload: rest }
    if (!named.name.startsWith('internal/')) {
      emitted.add(named.name)
      forwardEvent(named.name, named.payload)
    }
    return emit.apply(this, values)
  }
  const on = events.on
  events.on = function (this: typeof events, ...values: Array<unknown>) {
    if (typeof values[0] === 'string' && !values[0].startsWith('internal/')) listened.add(values[0])
    return on.apply(this, values)
  }
  const reflect = root.reflect
  const get = reflect.get
  reflect.get = function (this: typeof reflect, name: Json, ...rest: Array<unknown>) {
    if (typeof name === 'string' && !provided.includes(name)) asked.add(name)
    return get.call(this, name, ...rest)
  }
  const inject = parseInject(module.inject)
  const missing = inject.required.filter(name => !provided.includes(name))
  if (missing.length > 0) return { module, root, state: 'waiting' as const, missing, error: undefined }
  try {
    const fiber = root.plugin(module, spec.config)
    const settled = await Promise.race([
      Promise.resolve(fiber).then(() => 'active' as const),
      new Promise<'timeout'>(resolve => setTimeout(() => resolve('timeout'), 15_000)),
    ])
    if (settled === 'timeout') return { module, root, state: 'waiting' as const, missing: [], error: 'it did not finish activating within 15 seconds' }
    return { module, root, state: 'active' as const, missing: [], error: undefined }
  } catch (cause) {
    return { module, root, state: 'failed' as const, missing: [], error: messageOf(cause) }
  }
})()

const ownTools = tools.filter(tool => DshNaming.runtimeToolReason(tool.name) === undefined)
const objectSchema = (schema: JsonObject | undefined): JsonObject => (schema === undefined ? { type: 'object' } : schema)

const errorSchema: JsonObject = {
  type: 'object',
  properties: {
    _tag: { enum: ['DshToolFailed'] },
    tool: { type: 'string' },
    message: { type: 'string' },
    hint: { type: 'string' },
  },
  required: ['_tag', 'tool', 'message', 'hint'],
}

const operationsOf = () =>
  ownTools.map(tool => {
    const description = tool.description?.trim() || `DSH tool ${tool.name} from ${spec.package.name}.`
    const kind = DshNaming.kindOf({ name: tool.name, description })
    return {
      id: DshNaming.operationIdOf({ packageName: spec.package.name, toolName: tool.name }),
      kind,
      description: kind === 'mutation' && !/runs only when/iu.test(description) ? `${description} Runs only when the user asked.` : description,
      version: spec.package.version,
      input: objectSchema(tool.parameters),
      output: tool.output?.schema ?? {},
      error: errorSchema,
      expose: { title: tool.name, readOnly: kind === 'query', ...(DshNaming.isDestructive(tool.name) ? { destructive: true } : {}) },
    }
  })

const typertOf = async () => {
  if (spec.typert === null) return []
  const remote = (await import(fileUrl(spec.typert))).TYPERT_REMOTE
  const methods: Record<string, { readonly description?: string; readonly input: () => { readonly jsonSchema?: Json; readonly jsonSchemaError?: string } }> =
    remote?.methods ?? {}
  return Object.entries(methods).map(([endpoint, method]) => {
    const input = method.input()
    return {
      endpoint,
      description: method.description ?? '',
      input: input.jsonSchema ?? null,
      ...(input.jsonSchemaError === undefined ? {} : { inputError: String(input.jsonSchemaError) }),
    }
  })
}

if (describing) {
  write({
    t: 'report',
    state: loaded.state,
    ...(loaded.error === undefined ? {} : { error: loaded.error }),
    inject: parseInject(loaded.module.inject),
    missing: 'missing' in loaded ? loaded.missing : [],
    asked: [...asked].filter(name => !name.startsWith('$') && name !== 'loader').sort(),
    tools: ownTools.map(tool => ({
      name: tool.name,
      operation: DshNaming.operationIdOf({ packageName: spec.package.name, toolName: tool.name }),
      description: tool.description ?? '',
    })),
    operations: operationsOf(),
    runtimeTools: tools.filter(tool => DshNaming.runtimeToolReason(tool.name) !== undefined).map(tool => tool.name),
    guards: guards.length,
    commands,
    prompts,
    connection: [...connectionCalls].sort(),
    events: { listened: [...listened].sort(), emitted: [...emitted].sort() },
    settings: typeof loaded.module.Config?.toJSON === 'function' ? toJson(loaded.module.Config.toJSON()) : null,
    typert: await typertOf(),
  })
  process.exit(0)
}

if (loaded.state !== 'active') {
  console.error(
    loaded.state === 'waiting' && 'missing' in loaded && loaded.missing.length > 0
      ? `${spec.package.name} needs Cordis services notrecode does not provide: ${loaded.missing.join(', ')}`
      : `${spec.package.name} did not activate: ${loaded.error ?? loaded.state}`,
  )
  process.exit(3)
}

const operations = operationsOf()
const toolByContribution = new Map(ownTools.map((tool, index) => [`impl:${operations[index]!.id}`, tool]))
const guardTargets = [...operations.map(operation => operation.id), ...spec.guardOperations]
const guardTool = new Map(guardTargets.map(id => [id, ownTools.find((_, index) => operations[index]!.id === id)?.name ?? DshNaming.toolNameOf(id)]))

write({
  t: 'hello',
  protocol: 1,
  plugin: spec.plugin,
  operations,
  contributions: [
    ...operations.map(operation => ({ name: `impl:${operation.id}`, operation: operation.id, phase: 'impl', strength: 'default' })),
    ...(guards.length === 0 ? [] : guardTargets.map(operation => ({ name: `guard:${operation}`, operation, phase: 'admit' }))),
  ],
})

const controllers = new Map<number, AbortController>()

const settle = (id: number, frame: Settled) => {
  controllers.delete(id)
  const at = running.indexOf(id)
  if (at >= 0) running.splice(at, 1)
  write({ ...frame, id })
}

const verdictOf = (operation: string, payload: Json, id: number) => {
  const name = guardTool.get(operation) ?? DshNaming.toolNameOf(operation)
  for (const guard of guards) {
    const denial = guard({ name, arguments: payload, id: `admit-${id}` })
    if (typeof denial === 'string') return { _tag: 'Deny', reason: denial }
    const reason = isRecord(denial) && typeof denial['reason'] === 'string' ? denial['reason'] : undefined
    if (reason !== undefined) return { _tag: 'Deny', reason }
  }
  return { _tag: 'Allow' }
}

const onInvoke = async (frame: { readonly id: number; readonly contribution: string; readonly payload: Json }) => {
  if (frame.contribution.startsWith('guard:')) {
    try {
      settle(frame.id, { t: 'result', value: verdictOf(frame.contribution.slice('guard:'.length), frame.payload, frame.id) })
    } catch (cause) {
      settle(frame.id, {
        t: 'fault',
        message: `a guard of ${spec.package.name} threw: ${messageOf(cause)}`,
        hint: 'Fix the DSH plugin, or disable its import.',
      })
    }
    return
  }
  const tool = toolByContribution.get(frame.contribution)
  if (tool === undefined)
    return settle(frame.id, { t: 'fault', message: `unknown contribution ${frame.contribution}`, hint: 'Re-import the plugin (notre dsh sync).' })
  const controller = new AbortController()
  controllers.set(frame.id, controller)
  running.push(frame.id)
  try {
    const value = await tool.execute(frame.payload, {
      id: `call-${frame.id}`,
      name: tool.name,
      arguments: frame.payload,
      signal: controller.signal,
      deferContext: () => {},
      concludeTurn: () => {},
    })
    settle(frame.id, { t: 'result', value: toJson(value) })
  } catch (cause) {
    settle(frame.id, {
      t: 'error',
      error: {
        _tag: 'DshToolFailed',
        tool: tool.name,
        message: messageOf(cause),
        hint: `The DSH tool ${tool.name} (${spec.package.name}) refused or failed; read its message, fix the input or the plugin's settings, and retry.`,
      },
    })
  }
}

let buffered = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk: string) => {
  buffered += chunk
  let newline = buffered.indexOf('\n')
  while (newline >= 0) {
    const line = buffered.slice(0, newline)
    buffered = buffered.slice(newline + 1)
    newline = buffered.indexOf('\n')
    if (line.trim() === '') continue
    // oxlint-disable-next-line notrecode/no-direct-json-parse -- this child imports no modules (it starts before any runtime), so no Schema exists here.
    const frame = JSON.parse(line)
    if (frame.t === 'invoke') void onInvoke(frame)
    else if (frame.t === 'cancel') controllers.get(frame.id)?.abort()
    else if (frame.t === 'reply' && 'error' in frame)
      console.error(`${spec.package.name}: an event was not published: ${JSON.stringify(frame.error).slice(0, 300)}`)
  }
})
process.stdin.on('end', () => process.exit(0))
