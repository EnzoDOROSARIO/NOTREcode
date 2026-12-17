/* oxlint-disable notrecode/no-module-state -- the sandbox child is its own process, never imported by a reloaded server */
/**
 * The codemode sandbox child. The parent starts it as
 * `node --permission --allow-fs-read=<this file> --disallow-code-generation-from-strings --no-warnings <this file>`,
 * with an empty environment, so the process can read nothing but this file and cannot write files, spawn processes,
 * start workers, load addons or compile code from strings. The program runs in a fresh V8 context that holds only the
 * JavaScript built-ins plus `api`, `console` and `OperationError` defined by `prelude`; its only way out is one
 * string-only bridge: `{t:'call'}` lines on stdout, answered by `{t:'reply'}` lines on stdin. See the README's threat
 * model for what this does and does not stop.
 *
 * With the `psychoscript` backend the parent adds `psychoscript <entry url>` to the command line and read access to
 * the psychoscript and acorn packages: the program then runs in that interpreter instead of a V8 context, plain
 * JavaScript only, and reaches the same bridge through two host functions. The interpreter is imported when the child
 * starts, so a pre-started child has paid for it before its program arrives. psychoscript never runs in the server.
 *
 * With the `quickjs` backend the parent adds `quickjs <core entry url> <variant entry url> <memory MB>` and read access
 * to quickjs-emscripten's packages: the program runs in a QuickJS runtime compiled to WebAssembly, TypeScript types
 * stripped first, behind the same prelude and host functions.
 *
 * This file runs alone in that child and is never imported by the parent (a test checks it). It is the second of the
 * two `node:*` adapters in the repository: V8 contexts and TypeScript stripping exist only as Node built-ins and have
 * no Effect equivalent.
 */
// oxlint-disable-next-line no-restricted-imports -- sandbox child only: TypeScript stripping has no Effect equivalent
import { stripTypeScriptTypes } from 'node:module'
// oxlint-disable-next-line no-restricted-imports -- sandbox child only: V8 contexts have no Effect equivalent
import { createContext, Script } from 'node:vm'
import type * as Psychoscript from 'psychoscript'
import type * as QuickJSCore from 'quickjs-emscripten-core'
import type { QuickJSHandle, QuickJSSyncVariant, QuickJSWASMModule } from 'quickjs-emscripten-core'

/** A JSON value: the only payload the bridge carries, in both directions. */
type Json = null | boolean | number | string | ReadonlyArray<Json> | { readonly [key: string]: Json }

/** One call's failure, as the host encodes it for `OperationError`. */
interface CallFailure {
  readonly tag: string
  readonly operationId: string
  readonly message: string
  readonly data: Json
}

/** The first line the host writes: the program's source, and what its `api` exposes. */
interface StartMessage {
  readonly t: 'start'
  readonly code: string
  readonly operations: ReadonlyArray<string>
  readonly limits: { readonly maxLogBytes: number; readonly maxResultBytes: number }
}

/** Every line after it: the settled reply for one call, so the program's promise resolves or rejects. */
type ReplyMessage =
  | { readonly t: 'reply'; readonly id: number; readonly ok: true; readonly value: Json }
  | { readonly t: 'reply'; readonly id: number; readonly ok: false; readonly error: CallFailure }

interface Bridge {
  readonly receive: (text: string) => void
  readonly start: (program: () => Promise<Json | undefined>) => void
}

const host = globalThis.process
const stdout = host.stdout
const stdin = host.stdin
const exit = (code: number) => host.exit(code)
const write = (text: string, then?: () => void) => stdout.write(`${text}\n`, then)

// A promise the program forgot to await may reject after the program settled; that must not crash the child.
host.on('unhandledRejection', () => undefined)

const backend = host.argv[2]
// Started before anything is deleted below and before the program arrives: the import is most of this backend's start.
const psychoscript: Promise<typeof Psychoscript> | undefined = backend === 'psychoscript' ? import(host.argv[3] ?? '') : undefined
// Loaded before the deletions below, because Emscripten's loader reads `process` to find its WebAssembly file; the
// program runs inside WebAssembly and reaches none of this realm's globals either way.
const loadQuickjs = async (coreUrl: string, variantUrl: string) => {
  // This URL selects the ESM entry, whose default is the variant itself, not the CommonJS namespace in the package's types condition.
  const [core, variant]: [typeof QuickJSCore, { readonly default: QuickJSSyncVariant }] = await Promise.all([import(coreUrl), import(variantUrl)])
  return core.newQuickJSWASMModuleFromVariant(variant.default)
}
const quickjs: QuickJSWASMModule | undefined = backend === 'quickjs' ? await loadQuickjs(host.argv[3] ?? '', host.argv[4] ?? '') : undefined

// Defense in depth: nothing in the program's context references these, and code generation is off, so they should be
// unreachable anyway. Removing them means a future escape into this realm finds no process, network or module loader.
for (const name of ['process', 'Buffer', 'fetch', 'WebSocket', 'EventSource', 'Request', 'Response', 'Headers', 'FormData', 'navigator', 'global'])
  Reflect.deleteProperty(globalThis, name)

/**
 * Compiled inside the program's context (from its source text, so it closes over nothing in this realm). Everything it
 * creates belongs to the context; only strings cross to `send`, and only strings come back through `receive`.
 */
const prelude = (send: (text: string) => void, setupText: string): Bridge => {
  'use strict'
  // This prelude is compiled into the V8 context: it closes over nothing and the child may read only this file, so it
  // cannot import a Schema. JSON.parse is the whole decoder here.
  // oxlint-disable-next-line notrecode/no-direct-json-parse -- no imports exist inside the V8 context.
  const setup: { operations: Array<string>; limits: { maxLogBytes: number; maxResultBytes: number } } = JSON.parse(setupText)
  const pending = new Map<number, { resolve: (value: Json) => void; reject: (error: OperationError) => void }>()
  let logBytes = 0
  let truncated = false
  let nextId = 0
  let started = false

  class OperationError extends Error {
    readonly tag: string
    readonly operationId: string
    readonly data: Json
    constructor(error: CallFailure) {
      super(error.message)
      this.name = 'OperationError'
      this.tag = error.tag
      this.operationId = error.operationId
      this.data = error.data
    }
  }

  /**
   * The arguments of one console call as text: JSON where a value is JSON, a thrown value's own text otherwise, and
   * never a throw of its own.
   */
  const shown = (values: ReadonlyArray<unknown>): string =>
    values
      .map(value => {
        if (typeof value === 'string') return value
        if (value instanceof Error) return `${value.name}: ${value.message}`
        try {
          return JSON.stringify(value) ?? String(value)
        } catch {
          return String(value)
        }
      })
      .join(' ')

  const log =
    (level: string) =>
    (...values: Array<unknown>) => {
      if (truncated) return
      const line = (level === 'log' ? '' : `${level}: `) + shown(values)
      const room = setup.limits.maxLogBytes - logBytes
      if (line.length + 1 > room) {
        truncated = true
        if (room > 1) send(JSON.stringify({ t: 'log', line: line.slice(0, room - 1) }))
        logBytes = setup.limits.maxLogBytes
        return
      }
      logBytes += line.length + 1
      send(JSON.stringify({ t: 'log', line }))
    }

  const call = (operationId: string, input: Json | undefined) =>
    new Promise<Json>((resolve, reject) => {
      const id = ++nextId
      let text: string
      try {
        text = JSON.stringify({ t: 'call', id, operationId, input: input === undefined ? {} : input })
      } catch (error) {
        reject(new TypeError(`the input of ${operationId} is not JSON: ${shown([error])}`))
        return
      }
      pending.set(id, { resolve, reject })
      send(text)
    })

  const api: Record<string, Record<string, (input?: Json) => Promise<Json>>> = {}
  for (const operationId of setup.operations) {
    const dot = operationId.indexOf('.')
    const namespace = dot < 0 ? operationId : operationId.slice(0, dot)
    const method = dot < 0 ? 'call' : operationId.slice(dot + 1)
    const methods = api[namespace] ?? {}
    methods[method] = (input?: Json) => call(operationId, input)
    api[namespace] = methods
  }
  for (const methods of Object.values(api)) Object.freeze(methods)
  Object.freeze(api)

  const console = Object.freeze({ log: log('log'), info: log('info'), warn: log('warn'), error: log('error'), debug: log('debug') })
  Object.defineProperties(globalThis, {
    api: { value: api },
    console: { value: console },
    OperationError: { value: OperationError },
  })

  const lineOf = (error: unknown) => {
    const stack = error instanceof Error ? (error.stack ?? '') : ''
    const match = /program\.ts:(\d+):\d+/.exec(stack)
    return match === null ? null : Number(match[1]) - 1
  }

  const finish = (outcome: { ok: true; value: unknown } | { ok: false; error: unknown }) => {
    if (outcome.ok) {
      let text: string | undefined
      try {
        text = JSON.stringify(outcome.value)
      } catch (error) {
        text = JSON.stringify(`[the returned value is not JSON: ${shown([error])}]`)
      }
      if (text === undefined) text = 'null'
      if (text.length > setup.limits.maxResultBytes) {
        truncated = true
        text = JSON.stringify(`${text.slice(0, setup.limits.maxResultBytes)}… [result truncated]`)
      }
      send(`{"t":"done","ok":true,"value":${text},"truncated":${truncated}}`)
      return
    }
    const error = outcome.error
    // Errors raised by the engine on the host side (a rejected dynamic import) are not instances of this realm's Error.
    const isObject = typeof error === 'object' && error !== null
    const failure = {
      name: isObject && 'name' in error && typeof error.name === 'string' ? error.name : 'Error',
      message: isObject && 'message' in error && typeof error.message === 'string' ? error.message : shown([error]),
      line: lineOf(error),
      tag: error instanceof OperationError ? error.tag : null,
    }
    send(JSON.stringify({ t: 'done', ok: false, error: failure, truncated }))
  }

  return {
    receive: text => {
      // oxlint-disable-next-line notrecode/no-direct-json-parse -- inside the V8 context, which holds no imports (see setupText above).
      const reply: ReplyMessage = JSON.parse(text)
      const entry = pending.get(reply.id)
      if (entry === undefined) return
      pending.delete(reply.id)
      if (reply.ok) entry.resolve(reply.value)
      else entry.reject(new OperationError(reply.error ?? { tag: 'Unknown', operationId: '', message: 'unknown failure', data: null }))
    },
    start: program => {
      if (started) throw new Error('the program already started')
      started = true
      program().then(
        value => finish({ ok: true, value }),
        error => finish({ ok: false, error }),
      )
    },
  }
}

const fail = (name: string, message: string) => {
  write(JSON.stringify({ t: 'done', ok: false, error: { name, message, line: null, tag: null }, truncated: false }), () => exit(0))
}

const begin = (message: StartMessage): Bridge | undefined => {
  const context = createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false } })
  const makeBridge: (send: (text: string) => void, setupText: string) => Bridge = new Script(`(${prelude.toString()})`, {
    filename: 'prelude.js',
  }).runInContext(context)
  const send = (text: string) => {
    if (typeof text !== 'string') return
    if (text.startsWith('{"t":"done"')) write(text, () => exit(0))
    else write(text)
  }
  const bridge = makeBridge(send, JSON.stringify({ operations: message.operations, limits: message.limits }))
  let source: string
  try {
    source = stripTypeScriptTypes(`(async () => {\n${message.code}\n})`, { mode: 'strip' })
  } catch (error) {
    fail('SyntaxError', error instanceof Error ? error.message : String(error))
    return undefined
  }
  let program: () => Promise<Json | undefined>
  try {
    program = new Script(source, { filename: 'program.ts' }).runInContext(context)
  } catch (error) {
    fail('SyntaxError', error instanceof Error ? error.message : String(error))
    return undefined
  }
  bridge.start(program)
  return bridge
}

/**
 * Runs before the program inside an interpreter (psychoscript or QuickJS), so the program sees the same `api`,
 * `console` and `OperationError` as in a V8 context: `__call` and `__log` are the only host functions, and a call's
 * failure is rethrown here as an `OperationError`. The program's own body runs in an inner async function, so its
 * top-level names shadow these.
 */
const interpreterPrelude = [
  "const OperationError = class OperationError extends Error { constructor(failure) { super(failure.message); this.name = 'OperationError'; this.tag = failure.tag; this.operationId = failure.operationId; this.data = failure.data } }",
  "const console = (() => { const shown = values => values.map(value => { if (typeof value === 'string') return value; if (value instanceof Error) return value.name + ': ' + value.message; try { const text = JSON.stringify(value); return text === undefined ? String(value) : text } catch (error) { return String(value) } }).join(' '); const at = level => (...values) => { __log((level === 'log' ? '' : level + ': ') + shown(values)) }; return Object.freeze({ log: at('log'), info: at('info'), warn: at('warn'), error: at('error'), debug: at('debug') }) })()",
  "const api = (() => { const api = {}; for (const operationId of __operations) { const dot = operationId.indexOf('.'); const namespace = dot < 0 ? operationId : operationId.slice(0, dot); const method = dot < 0 ? 'call' : operationId.slice(dot + 1); const methods = api[namespace] ?? {}; methods[method] = async input => { const reply = await __call(operationId, input === undefined ? {} : input); if (reply.ok) return reply.value; throw new OperationError(reply.error) }; api[namespace] = methods } for (const methods of Object.values(api)) Object.freeze(methods); return Object.freeze(api) })()",
  'try {',
  'return { ok: true, value: await (async () => {',
]
const interpreterEpilogue = [
  '})() }',
  "} catch (error) { const isError = typeof error === 'object' && error !== null; return { ok: false, error: { name: isError && typeof error.name === 'string' ? error.name : 'Error', message: isError && typeof error.message === 'string' ? error.message : String(error), stack: isError && typeof error.stack === 'string' ? error.stack : '', tag: error instanceof OperationError ? error.tag : null } } }",
]

/** What the bridge gives an interpreter: the program's operations, and the two host functions behind `api` and `console`. */
interface InterpreterHost {
  readonly operations: ReadonlyArray<string>
  /** The parent decodes the call line and refuses an operation outside the program's api, so the id is passed on as is. */
  readonly call: (operationId: Json, input: Json) => Promise<{ readonly ok: true; readonly value: Json } | { readonly ok: false; readonly error: CallFailure }>
  readonly log: (line: Json) => void
}

/** The envelope the epilogue returns, or why the source did not run to it (a line in the interpreter's own numbering). */
type InterpreterResult =
  | { readonly ok: true; readonly value: Json }
  | { readonly ok: false; readonly name: string; readonly message: string; readonly line: number | null }

interface Interpreter {
  /** Lines the interpreter puts before the program's first line. */
  readonly prefixLines: number
  /** Finds program lines in an error's stack, in the interpreter's own numbering. */
  readonly stackLine: RegExp
  readonly execute: (code: string, host: InterpreterHost) => Promise<InterpreterResult>
}

/** psychoscript's diagnostic kinds that mean the source never ran. */
const syntaxKinds = new Set(['ParseError', 'UnsupportedSyntax'])

const psychoscriptInterpreter = (module: typeof Psychoscript): Interpreter => ({
  prefixLines: interpreterPrelude.length,
  stackLine: /<program>:(\d+):\d+/g,
  execute: async (code, host) => {
    const runtime = module.Runtime.make({
      globals: () => ({
        __call: module.Host.fn(([operationId, input]) => host.call(operationId ?? null, input ?? null), { type: 'async' }),
        __log: module.Host.fn(([line]) => host.log(line ?? null)),
      }),
      limits: { maxValueDepth: 128 },
      reuse: false,
    })
    const result = await runtime.execute([...interpreterPrelude, code, ...interpreterEpilogue].join('\n'), {
      bindings: { __operations: [...host.operations] },
    })
    if (result.ok) return { ok: true, value: result.value }
    const diagnostic = result.error
    const firstLine = diagnostic.message.split('\n')[0] ?? diagnostic.message
    const named = /^([A-Za-z]*Error): (.*)$/s.exec(firstLine)
    const line = diagnostic.location?.line ?? null
    if (syntaxKinds.has(diagnostic.kind)) return { ok: false, name: 'SyntaxError', message: named?.[2] ?? firstLine, line }
    return { ok: false, name: named?.[1] ?? diagnostic.kind, message: named?.[2] ?? firstLine, line }
  },
})

/**
 * QuickJS has its own `eval` and `Function`: they reach only the interpreter, but a program sees the same "no code
 * generation" as on the other backends. The interpreter needs its eval intrinsic to compile the program at all, so the
 * prelude takes the string entry points away from the program instead.
 */
const quickjsPrefix = [
  '(async () => {',
  "{ const blocked = function () { throw new EvalError('code generation from strings is disabled') }; blocked.prototype = Function.prototype; for (const proto of [Function.prototype, Object.getPrototypeOf(async function () {}), Object.getPrototypeOf(function* () {}), Object.getPrototypeOf(async function* () {})]) Object.defineProperty(proto, 'constructor', { value: blocked }); Object.defineProperty(globalThis, 'eval', { value: blocked }); Object.defineProperty(globalThis, 'Function', { value: blocked }) }",
  'const __operations = JSON.parse(__operationsJson); const __call = (operationId, input) => __callJson(operationId, JSON.stringify(input)).then(JSON.parse); const __log = line => __logLine(String(line))',
]
const quickjsSuffix = ['})().then(envelope => JSON.stringify(envelope))']

/**
 * A QuickJS runtime per program, compiled to WebAssembly (quickjs-emscripten, MIT): only JSON strings cross between it
 * and this process, through three host functions. Its memory is its own WebAssembly heap, capped at the program's
 * memory limit; this child exits after the program, so nothing is disposed.
 */
const quickjsInterpreter = (module: QuickJSWASMModule, memoryMb: number): Interpreter => ({
  prefixLines: quickjsPrefix.length + interpreterPrelude.length,
  stackLine: /program\.js:(\d+)/g,
  execute: async (code, host) => {
    const runtime = module.newRuntime()
    runtime.setMemoryLimit(memoryMb * 1024 * 1024)
    const vm = runtime.newContext()
    const define = (name: string, fn: (...handles: ReadonlyArray<QuickJSHandle>) => QuickJSHandle | undefined) => {
      const handle = vm.newFunction(name, fn)
      vm.setProp(vm.global, name, handle)
      handle.dispose()
    }
    define('__callJson', (idHandle, inputHandle) => {
      const deferred = vm.newPromise()
      // oxlint-disable-next-line notrecode/no-direct-json-parse -- the JSON text was written by JSON.stringify inside the interpreter.
      const input: Json = JSON.parse(inputHandle === undefined ? 'null' : vm.getString(inputHandle))
      void host.call(idHandle === undefined ? '' : vm.getString(idHandle), input).then(reply => {
        const text = vm.newString(JSON.stringify(reply))
        deferred.resolve(text)
        text.dispose()
        deferred.dispose()
        runtime.executePendingJobs()
      })
      return deferred.handle
    })
    define('__logLine', line => {
      host.log(line === undefined ? '' : vm.getString(line))
      return undefined
    })
    const operations = vm.newString(JSON.stringify(host.operations))
    vm.setProp(vm.global, '__operationsJson', operations)
    operations.dispose()
    // Only the prelude can throw past the epilogue's catch, so this reads QuickJS's own errors: each field as a string.
    const failure = (handle: QuickJSHandle): InterpreterResult => {
      const read = (key: string) => {
        const property = vm.getProp(handle, key)
        const text = vm.getString(property)
        property.dispose()
        return text
      }
      const name = read('name')
      const line = /program\.js:(\d+)/.exec(read('stack'))
      const message = read('message')
      handle.dispose()
      return { ok: false, name: name === 'undefined' ? 'Error' : name, message, line: line === null ? null : Number(line[1]) }
    }
    let program: string
    try {
      // Stripped inside the same wrapper the process backend uses; `strip` keeps every line where it was.
      program = stripTypeScriptTypes(`(async () => {\n${code}\n})`, { mode: 'strip' }).split('\n').slice(1, -1).join('\n')
    } catch (error) {
      return { ok: false, name: 'SyntaxError', message: error instanceof Error ? error.message : String(error), line: null }
    }
    const source = [...quickjsPrefix, ...interpreterPrelude, program, ...interpreterEpilogue, ...quickjsSuffix].join('\n')
    const evaluated = vm.evalCode(source, 'program.js')
    if (evaluated.error !== undefined) return failure(evaluated.error)
    const settled = vm.resolvePromise(evaluated.value)
    evaluated.value.dispose()
    runtime.executePendingJobs()
    const outcome = await settled
    if (outcome.error !== undefined) return failure(outcome.error)
    const text = vm.getString(outcome.value)
    outcome.value.dispose()
    // oxlint-disable-next-line notrecode/no-direct-json-parse -- the JSON text was written by JSON.stringify inside the interpreter.
    const value: Json = JSON.parse(text)
    return { ok: true, value }
  },
})

/**
 * One throwaway run through the prelude, an `api` call, a log line and a caught error, before any program arrives: the
 * first run in a fresh process compiles the interpreter's own code lazily, and a pre-started child should pay that
 * while it idles. Its host functions reach nothing; the program gets a new runtime.
 */
const warmUp = (interpreter: Interpreter) =>
  interpreter
    .execute(
      "const reply = await api.warm.up({ n: 1 })\nconsole.log('warm', reply)\ntry { throw new TypeError('warm') } catch (error) { return [reply.n, error.name] }",
      {
        operations: ['warm.up'],
        call: () => Promise.resolve({ ok: true, value: { n: 1 } }),
        log: () => undefined,
      },
    )
    .then(() => interpreter)

const isRecord = (value: Json | undefined): value is { readonly [key: string]: Json } => typeof value === 'object' && value !== null && !Array.isArray(value)

const beginInterpreter = (message: StartMessage, loading: Promise<Interpreter>) => {
  const pending = new Map<number, (reply: ReplyMessage) => void>()
  const codeLines = message.code.split('\n').length
  let nextId = 0
  let logBytes = 0
  let truncated = false

  const done = (text: string) => write(text, () => exit(0))
  const failWith = (error: { name: string; message: string; line: number | null; tag: string | null }) =>
    done(JSON.stringify({ t: 'done', ok: false, error, truncated }))

  const run = async () => {
    const interpreter = await loading
    // A program line from the interpreter's numbering, or null for a frame in the prelude or the epilogue.
    const programLine = (line: number | null) => {
      const own = line === null ? 0 : line - interpreter.prefixLines
      return own >= 1 && own <= codeLines ? own : null
    }
    const lineOfStack = (stack: string) => {
      for (const match of stack.matchAll(interpreter.stackLine)) {
        const line = programLine(Number(match[1]))
        if (line !== null) return line
      }
      return null
    }
    const result = await interpreter.execute(message.code, {
      operations: message.operations,
      call: (operationId, input) =>
        new Promise<ReplyMessage>(resolve => {
          const id = ++nextId
          pending.set(id, resolve)
          write(JSON.stringify({ t: 'call', id, operationId, input }))
        }).then(reply => (reply.ok ? { ok: true, value: reply.value } : { ok: false, error: reply.error })),
      log: line => {
        if (truncated || typeof line !== 'string') return
        const room = message.limits.maxLogBytes - logBytes
        if (line.length + 1 > room) {
          truncated = true
          if (room > 1) write(JSON.stringify({ t: 'log', line: line.slice(0, room - 1) }))
          logBytes = message.limits.maxLogBytes
          return
        }
        logBytes += line.length + 1
        write(JSON.stringify({ t: 'log', line }))
      },
    })
    if (!result.ok) return failWith({ name: result.name, message: result.message, line: programLine(result.line), tag: null })
    const envelope = result.value
    if (isRecord(envelope) && envelope.ok === false && isRecord(envelope.error)) {
      const error = envelope.error
      return failWith({
        name: typeof error.name === 'string' ? error.name : 'Error',
        message: typeof error.message === 'string' ? error.message : '',
        line: lineOfStack(typeof error.stack === 'string' ? error.stack : ''),
        tag: typeof error.tag === 'string' ? error.tag : null,
      })
    }
    const value = isRecord(envelope) && envelope.ok === true ? envelope.value : envelope
    let text = JSON.stringify(value) ?? 'null'
    if (text.length > message.limits.maxResultBytes) {
      truncated = true
      text = JSON.stringify(`${text.slice(0, message.limits.maxResultBytes)}… [result truncated]`)
    }
    done(`{"t":"done","ok":true,"value":${text},"truncated":${truncated}}`)
  }
  run().catch(error => failWith({ name: 'SandboxCrashed', message: error instanceof Error ? error.message : String(error), line: null, tag: null }))

  return (line: string) => {
    // oxlint-disable-next-line notrecode/no-direct-json-parse -- the child is spawned with read access to its runner and the interpreter only, so it cannot import a Schema.
    const reply: ReplyMessage = JSON.parse(line)
    const resolve = pending.get(reply.id)
    if (resolve === undefined) return
    pending.delete(reply.id)
    resolve(reply)
  }
}

const interpreter: Promise<Interpreter> | undefined =
  psychoscript?.then(psychoscriptInterpreter) ?? (quickjs === undefined ? undefined : Promise.resolve(quickjsInterpreter(quickjs, Number(host.argv[5]))))
// Warmed while the child idles, so a pre-started child has paid the import and the first run's compile.
const interpreterReady = interpreter?.then(warmUp)

/** Where reply lines go once the program started: the V8 bridge or the interpreter run. */
let receive: ((line: string) => void) | undefined
let buffered = ''
stdin.setEncoding('utf8')
stdin.on('data', (chunk: string) => {
  buffered += chunk
  for (let newline = buffered.indexOf('\n'); newline >= 0; newline = buffered.indexOf('\n')) {
    const line = buffered.slice(0, newline)
    buffered = buffered.slice(newline + 1)
    if (receive !== undefined) {
      receive(line)
      continue
    }
    // oxlint-disable-next-line notrecode/no-direct-json-parse -- the child is spawned with --allow-fs-read of this file only, so it cannot import a Schema.
    const message: StartMessage = JSON.parse(line)
    if (interpreterReady === undefined) receive = begin(message)?.receive ?? (() => undefined)
    else receive = beginInterpreter(message, interpreterReady)
  }
})
