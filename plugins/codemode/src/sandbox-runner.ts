/**
 * The codemode sandbox child. The parent starts it as
 * `node --permission --allow-fs-read=<this file> --disallow-code-generation-from-strings --no-warnings <this file>`,
 * with an empty environment, so the process can read nothing but this file and cannot write files, spawn processes,
 * start workers, load addons or compile code from strings. The program runs in a fresh V8 context that holds only the
 * JavaScript built-ins plus `api`, `console` and `OperationError` defined by `prelude`; its only way out is one
 * string-only bridge: `{t:'call'}` lines on stdout, answered by `{t:'reply'}` lines on stdin. See the README's threat
 * model for what this does and does not stop.
 *
 * This file runs alone in that child and is never imported by the parent (a test checks it). It is the second of the
 * two `node:*` adapters in the repository: V8 contexts and TypeScript stripping exist only as Node built-ins and have
 * no Effect equivalent.
 */
// oxlint-disable-next-line no-restricted-imports -- sandbox child only: TypeScript stripping has no Effect equivalent
import { stripTypeScriptTypes } from 'node:module'
// oxlint-disable-next-line no-restricted-imports -- sandbox child only: V8 contexts have no Effect equivalent
import { createContext, Script } from 'node:vm'

interface StartMessage {
  readonly t: 'start'
  readonly code: string
  readonly operations: ReadonlyArray<string>
  readonly limits: { readonly maxLogBytes: number; readonly maxResultBytes: number }
}

interface Bridge {
  readonly receive: (text: string) => void
  readonly start: (program: () => Promise<unknown>) => void
}

const host = globalThis.process
const stdout = host.stdout
const stdin = host.stdin
const exit = (code: number) => host.exit(code)
const write = (text: string, then?: () => void) => stdout.write(`${text}\n`, then)

// A promise the program forgot to await may reject after the program settled; that must not crash the child.
host.on('unhandledRejection', () => undefined)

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
  const setup: { operations: Array<string>; limits: { maxLogBytes: number; maxResultBytes: number } } = JSON.parse(setupText)
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: unknown) => void }>()
  const logs: Array<string> = []
  let logBytes = 0
  let truncated = false
  let nextId = 0
  let started = false

  class OperationError extends Error {
    readonly tag: string
    readonly operationId: string
    readonly data: unknown
    constructor(error: { tag: string; operationId: string; message: string; data: unknown }) {
      super(error.message)
      this.name = 'OperationError'
      this.tag = error.tag
      this.operationId = error.operationId
      this.data = error.data
    }
  }

  const show = (value: unknown): string => {
    if (typeof value === 'string') return value
    if (value instanceof Error) return `${value.name}: ${value.message}`
    try {
      return JSON.stringify(value) ?? String(value)
    } catch {
      return String(value)
    }
  }

  const log =
    (level: string) =>
    (...values: Array<unknown>) => {
      if (truncated) return
      const line = (level === 'log' ? '' : `${level}: `) + values.map(show).join(' ')
      const room = setup.limits.maxLogBytes - logBytes
      if (line.length + 1 > room) {
        truncated = true
        if (room > 1) logs.push(line.slice(0, room - 1))
        logBytes = setup.limits.maxLogBytes
        return
      }
      logBytes += line.length + 1
      logs.push(line)
    }

  const call = (operationId: string, input: unknown) =>
    new Promise((resolve, reject) => {
      const id = ++nextId
      let text: string
      try {
        text = JSON.stringify({ t: 'call', id, operationId, input: input === undefined ? {} : input })
      } catch (error) {
        reject(new TypeError(`the input of ${operationId} is not JSON: ${show(error)}`))
        return
      }
      pending.set(id, { resolve, reject })
      send(text)
    })

  const api: Record<string, Record<string, (input?: unknown) => Promise<unknown>>> = {}
  for (const operationId of setup.operations) {
    const dot = operationId.indexOf('.')
    const namespace = dot < 0 ? operationId : operationId.slice(0, dot)
    const method = dot < 0 ? 'call' : operationId.slice(dot + 1)
    const methods = api[namespace] ?? {}
    methods[method] = (input?: unknown) => call(operationId, input)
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
        text = JSON.stringify(`[the returned value is not JSON: ${show(error)}]`)
      }
      if (text === undefined) text = 'null'
      if (text.length > setup.limits.maxResultBytes) {
        truncated = true
        text = JSON.stringify(`${text.slice(0, setup.limits.maxResultBytes)}… [result truncated]`)
      }
      send(`{"t":"done","ok":true,"value":${text},"logs":${JSON.stringify(logs)},"truncated":${truncated}}`)
      return
    }
    const error = outcome.error
    // Errors raised by the engine on the host side (a rejected dynamic import) are not instances of this realm's Error.
    const isObject = typeof error === 'object' && error !== null
    const failure = {
      name: isObject && 'name' in error && typeof error.name === 'string' ? error.name : 'Error',
      message: isObject && 'message' in error && typeof error.message === 'string' ? error.message : show(error),
      line: lineOf(error),
      tag: error instanceof OperationError ? error.tag : null,
    }
    send(JSON.stringify({ t: 'done', ok: false, error: failure, logs, truncated }))
  }

  return {
    receive: text => {
      const reply: { id: number; ok: boolean; value?: unknown; error?: { tag: string; operationId: string; message: string; data: unknown } } = JSON.parse(text)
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
  write(JSON.stringify({ t: 'done', ok: false, error: { name, message, line: null, tag: null }, logs: [], truncated: false }), () => exit(0))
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
  let program: () => Promise<unknown>
  try {
    program = new Script(source, { filename: 'program.ts' }).runInContext(context)
  } catch (error) {
    fail('SyntaxError', error instanceof Error ? error.message : String(error))
    return undefined
  }
  bridge.start(program)
  return bridge
}

let bridge: Bridge | undefined
let buffered = ''
stdin.setEncoding('utf8')
stdin.on('data', (chunk: string) => {
  buffered += chunk
  for (let newline = buffered.indexOf('\n'); newline >= 0; newline = buffered.indexOf('\n')) {
    const line = buffered.slice(0, newline)
    buffered = buffered.slice(newline + 1)
    if (bridge !== undefined) {
      bridge.receive(line)
      continue
    }
    const message: StartMessage = JSON.parse(line)
    bridge = begin(message)
  }
})
