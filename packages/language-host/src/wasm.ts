import type { CallContext } from '@extism/extism'
import { Cause, Effect, Exit, Option, type Scope, Schema, Semaphore } from 'effect'
import { type Callbacks, type CallRuntime, type LanguagePluginFault, type Transport, Bind } from './bind.ts'
import { type CallbackReply, type CallExit, decodeHello, type Hello } from './protocol.ts'

export interface WasmStart {
  readonly plugin: string
  readonly bytes: Uint8Array
  /** `main` runs the module on the host's thread (fast; kernel callbacks must answer synchronously). `worker` runs it in a worker thread terminated with its generation. */
  readonly thread: 'main' | 'worker'
  /** WebAssembly pages of 64 KiB the module may grow to. */
  readonly maxPages: number
}

const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json))

const errorPrefix = 'Plugin-originated error: '

/** A module error is `{ "error": <typed error> }` (a typed failure) or any other text (a fault). */
const exitOfError = (message: string): Effect.Effect<CallExit> => {
  const text = message.startsWith(errorPrefix) ? message.slice(errorPrefix.length) : message
  return decodeJson(text).pipe(
    Effect.map((json): CallExit =>
      typeof json === 'object' && json !== null && !Array.isArray(json) && 'error' in json && json.error !== undefined
        ? { _tag: 'Failure', error: json.error }
        : { _tag: 'Fault', message: text },
    ),
    Effect.orElseSucceed((): CallExit => ({ _tag: 'Fault', message: text })),
  )
}

const asyncCallback: CallbackReply = {
  error: {
    _tag: 'Defect',
    message: 'this kernel call did not answer synchronously, and a WASM plugin on the main thread cannot wait',
    hint: 'Run the plugin with thread "worker" (polyglot.wasm.thread), or call only operations that answer synchronously.',
  },
}

const defaultRuntime: CallRuntime = { promise: Effect.runPromise, syncExit: Effect.runSyncExit }

const decodeKernelCall = Schema.decodeUnknownEffect(Schema.Struct({ operation: Schema.String, input: Schema.Json }))

/**
 * Loads an Extism module for the lifetime of the current scope. No WASI: the module sees no files, clock, environment or
 * network; its only way out is `extism:host/user` `notrecode_invoke` (JSON `{ operation, input }` in, `{ ok } | { error }`
 * out), checked against the grant. Exports: `hello` (no input, the hello document) and one function per contribution,
 * named like it, taking the payload JSON and returning the result JSON. Calls are serialized: Extism resets the module's
 * memory on every call.
 */
export const startWasm = Effect.fn('wasm start')(function* (
  options: WasmStart,
): Effect.fn.Return<{ readonly hello: Hello; readonly transport: Transport }, LanguagePluginFault, Scope.Scope> {
  const plugin = options.plugin
  const extism = yield* Effect.tryPromise({
    try: () => import('@extism/extism'),
    catch: error =>
      Bind.fault(plugin, `the Extism runtime could not load: ${String(error)}`, 'Reinstall notrecode: @extism/extism ships with @notrecode/language-host.'),
  })
  let current: { readonly callbacks: Callbacks; readonly runtime: CallRuntime } | undefined
  /** A call outside a contribution call still answers, on a runtime that belongs to no call. */
  const runtimeOf = (): CallRuntime => current?.runtime ?? defaultRuntime
  const reply = (request: Schema.Json) =>
    Effect.gen(function* () {
      const decoded = yield* decodeKernelCall(request)
      if (current === undefined) return { error: { _tag: 'Defect', message: 'a kernel call outside a contribution call' } } satisfies CallbackReply
      return yield* current.callbacks(decoded)
    }).pipe(Effect.orElseSucceed((): CallbackReply => ({ error: { _tag: 'Defect', message: 'notrecode_invoke takes {"operation","input"}' } })))
  // oxlint-disable-next-line effect-antislop/no-domain-effect-run -- a WASM host import is a sync callback: the guest's request is decoded at this boundary
  const requestOf = (text: string) => Effect.runSync(Effect.orElseSucceed(decodeJson(text), () => null))
  const invokeMain = (context: CallContext, offset: bigint) => {
    const exit = runtimeOf().syncExit(reply(requestOf(context.read(offset)?.text() ?? '')))
    return context.store(JSON.stringify(Exit.isSuccess(exit) ? exit.value : asyncCallback))
  }
  const invokeWorker = async (context: CallContext, offset: bigint) =>
    context.store(JSON.stringify(await runtimeOf().promise(reply(requestOf(context.read(offset)?.text() ?? '')))))
  const module = yield* Effect.acquireRelease(
    Effect.tryPromise({
      try: () =>
        extism.createPlugin(
          { wasm: [{ data: options.bytes }] },
          {
            useWasi: false,
            runInWorker: options.thread === 'worker',
            memory: { maxPages: options.maxPages },
            functions: { 'extism:host/user': { notrecode_invoke: options.thread === 'worker' ? invokeWorker : invokeMain } },
          },
        ),
      catch: error =>
        Bind.fault(
          plugin,
          `its WebAssembly module did not load: ${String(error)}`,
          `Rebuild ${plugin} as an Extism plugin that imports only extism:host/env and extism:host/user notrecode_invoke.`,
        ),
    }),
    loaded => Effect.promise(() => loaded.close()),
  )
  const lock = yield* Semaphore.make(1)
  const run = (name: string, input: string) =>
    Effect.tryPromise({ try: () => module.call(name, input), catch: error => (error instanceof Error ? error.message : String(error)) })
  const helloText = yield* run('hello', '').pipe(
    Effect.mapError(message => Bind.fault(plugin, `its hello export failed: ${message}`, `Export a "hello" function that outputs the hello document.`)),
  )
  const hello = yield* decodeJson(helloText?.text() ?? '').pipe(
    Effect.flatMap(decodeHello),
    Effect.mapError(error => Bind.fault(plugin, `its hello is invalid: ${error.message}`, 'Output the hello document of protocol 1 from the "hello" export.')),
  )

  const transport: Transport = {
    call: request =>
      lock.withPermit(
        Effect.gen(function* () {
          current = { callbacks: request.callbacks, runtime: request.runtime }
          const output = yield* Effect.exit(run(request.contribution.name, JSON.stringify(request.payload)))
          current = undefined
          if (Exit.isFailure(output)) {
            return yield* exitOfError(Option.getOrElse(Cause.findErrorOption(output.cause), () => 'the module trapped'))
          }
          return yield* decodeJson(output.value?.text() ?? 'null').pipe(
            Effect.map((value): CallExit => ({ _tag: 'Success', value })),
            Effect.orElseSucceed((): CallExit => ({ _tag: 'Fault', message: `${request.contribution.name} returned something that is not JSON` })),
          )
        }),
      ),
  }
  return { hello, transport }
})
