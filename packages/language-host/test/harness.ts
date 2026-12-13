import * as NodeServices from '@effect/platform-node/NodeServices'
import { Host, layerNode } from '@notrecode/host'
import { contribute } from '@notrecode/kernel/contribution'
import { type WireError } from '@notrecode/kernel/errors'
import { makeKernel } from '@notrecode/kernel/kernel'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { toolsExposed } from '@notrecode/runtime-contracts/exposure'
import { Cause, Effect, Exit, FileSystem, Layer, Option, Path, Schema } from 'effect'
import { type LanguageGrant, type LanguageHostOptions, type LanguagePluginSpec, makeLanguageHost } from '../src/index.ts'

export const platform = Layer.mergeAll(NodeServices.layer, layerNode)

const demoName = defineOperation({
  id: 'demo.name',
  kind: 'query',
  description: 'The name plugins greet.',
  input: Schema.Struct({}),
  output: Schema.String,
})

/** What a foreign plugin calls back into, and the `tools.exposed` its exposure marks extend. */
export const demo = definePlugin({
  id: 'demo',
  version: '1.0.0',
  operations: [demoName, toolsExposed],
  setup: Effect.succeed([
    contribute(demoName).impl({ name: 'ada', run: () => Effect.succeed('Ada') }),
    contribute(toolsExposed).impl({ name: 'base', strength: 'default', run: () => Effect.succeed([]) }),
  ]),
})

export const noGrant: LanguageGrant = { read: [], write: [], childProcess: false, net: false, secrets: [], operations: [] }

const examples = Effect.flatMap(Path.Path, path => Effect.orDie(path.fromFileUrl(new URL('../examples', import.meta.url))))

export const exampleSpec = (options: Omit<LanguagePluginSpec, 'root'> & { readonly directory: string }) =>
  Effect.gen(function* () {
    const path = yield* Path.Path

    const { directory, ...rest } = options
    return { ...rest, root: path.join(yield* examples, directory) } satisfies LanguagePluginSpec
  })

/** A kernel serving `demo` and the plugin, for the current scope. */
export const serve = (spec: LanguagePluginSpec, options?: LanguageHostOptions) =>
  Effect.gen(function* () {
    const host = yield* makeLanguageHost(options)
    const kernel = yield* makeKernel([demo, host.plugin(spec)])

    return { kernel, host, generation: yield* kernel.generation }
  })

/** The typed failure an encoded call ended with (an operation's own error unwrapped), or the defect's message. */
const Tagged = Schema.Struct({ _tag: Schema.String, hint: Schema.optionalKey(Schema.String) })

type Outcome<A> =
  | { readonly _tag: 'Success'; readonly value: A }
  | { readonly _tag: 'Failure'; readonly error: unknown; readonly tag: string; readonly hint: string | undefined }
  | { readonly _tag: 'Defect'; readonly message: string }

export const outcomeOf = <A>(exit: Exit.Exit<A, WireError>): Outcome<A> => {
  if (Exit.isSuccess(exit)) return { _tag: 'Success', value: exit.value }
  const failure = Cause.findErrorOption(exit.cause)
  if (Option.isNone(failure)) return { _tag: 'Defect', message: String(Cause.squash(exit.cause)) }
  const error = failure.value._tag === 'OperationFailed' ? failure.value.error : failure.value
  const tagged = Schema.decodeUnknownOption(Tagged)(error)
  return {
    _tag: 'Failure',
    error,
    tag: Option.match(tagged, { onNone: () => 'untagged', onSome: each => each._tag }),
    hint: Option.getOrUndefined(tagged)?.hint,
  }
}

/** The tag of a typed failure, or the outcome's own tag. */
export const tagOf = <A>(outcome: Outcome<A>) => (outcome._tag === 'Failure' ? outcome.tag : outcome._tag)

export const exists = (file: string) => Effect.flatMap(FileSystem.FileSystem, fs => fs.exists(file).pipe(Effect.orElseSucceed(() => false)))

export const hostPlatform = Effect.map(Host, host => host.platform)
