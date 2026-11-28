import { Effect, type FileSystem, type Path, Schema, type Stdio } from 'effect'
import type { ChildProcessSpawner } from 'effect/process'
import type { Caller } from './caller.ts'
import type { Confirm } from './confirm.ts'
import { failure, type CliFailure } from './errors.ts'
import type { Output } from './output.ts'

export { Caller, type CallerShape } from './caller.ts'
export { Confirm, type ConfirmOptions } from './confirm.ts'
export { CliFailure, type ErrorCode, errorCodes, failure } from './errors.ts'
export { isoTime } from './format.ts'
export { readInput } from './input.ts'
export { Output, type OutputShape, render, renderElement } from './output.ts'
export { projectPath } from './project.ts'
export { CliSettings, type CliSettingsShape } from './settings.ts'

/**
 * What the CLI entry point provides once (`NodeServices.layer`), beside the command's own services: a command that reads
 * stdin, writes the file it is asked for or opens the user's editor on one takes these from the context.
 */
type PlatformServices = FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner | Stdio.Stdio

export type CommandServices = Caller | Confirm | Output | PlatformServices

/** A command module's flag and argument syntax as JSON Schema, generated into the surface table so `--help` reads it without loading the module. */
export interface CliSyntax {
  readonly args: Schema.Json
  readonly flags: Schema.Json
  /**
   * Argument name (as its Schema field is spelled) → the environment variable that fills it when the caller omits it, so an
   * agent turn's shell reaches its own thread without a flag (`thread` ← `MAO_THREAD_ID`). The CLI reads it while parsing,
   * which keeps `mao threads show` refusing a missing thread exactly like a hand-written argument did.
   */
  readonly env?: Readonly<Record<string, string>>
}

export interface CliCommand {
  readonly syntax: () => CliSyntax
  readonly run: (input: { readonly args: unknown; readonly flags: unknown; readonly usage: string }) => Effect.Effect<void, CliFailure, CommandServices>
}

const documentOf = (schema: Schema.Top): Schema.Json => {
  const document = Schema.toJsonSchemaDocument(schema)
  return Schema.decodeUnknownSync(Schema.Json)({ ...document.schema, $defs: document.definitions })
}

/** Declare arguments, flags and a handler. The CLI supplies services and validates parsed values before the handler runs. */
export const defineCliCommand = <A extends Schema.Struct.Fields, F extends Schema.Struct.Fields>(options: {
  readonly args: Schema.Struct<A> & Schema.Decoder<Schema.Struct<A>['Type']>
  readonly flags: Schema.Struct<F> & Schema.Decoder<Schema.Struct<F>['Type']>
  /** An argument's Schema field name → the environment variable the CLI reads when the caller omits it. */
  readonly env?: Readonly<Record<string, string>>
  readonly run: (input: {
    readonly args: Schema.Struct<A>['Type']
    readonly flags: Schema.Struct<F>['Type']
  }) => Effect.Effect<void, CliFailure, CommandServices>
}): CliCommand => ({
  syntax: () => {
    const syntax = { args: documentOf(options.args), flags: documentOf(options.flags) }
    return options.env === undefined ? syntax : { ...syntax, env: options.env }
  },
  run: input =>
    Effect.gen(function* () {
      const args = yield* Schema.decodeUnknownEffect(options.args)(input.args)
      const flags = yield* Schema.decodeUnknownEffect(options.flags)(input.flags)
      return yield* options.run({ args, flags })
    }).pipe(
      Effect.catchTag('SchemaError', error =>
        Effect.fail(failure(error.message, `Run \`${input.usage} --help\` for its arguments and flags.`, 'invalid_value')),
      ),
    ),
})
