import { renderedFromFormatter, RenderFormatterOutput, renderOutput } from '@maocode/mcp/render'
import { Config, Effect, Option, Schema } from 'effect'
import { confirm } from '../confirm.ts'
import { cliErrors } from '../errors.ts'
import { formats } from '../format.ts'
import { Output, render } from '../output.ts'
import { capabilities as knownCapabilities } from '../profile.ts'
import { withCliRuntime } from '../runtime.ts'
import { CliSettings } from '../settings.ts'
import { readInput } from '../stdin.ts'
import type { GeneratedCommand } from './plan.ts'
import type { FieldSpec } from '@maocode/mcp/schema-fields'

const InputObject = Schema.Record(Schema.String, Schema.Unknown)
type InputObject = typeof InputObject.Type

const objectOf = (value: unknown): InputObject | undefined => Option.getOrUndefined(Schema.decodeUnknownOption(InputObject)(value))

/** `{a: {b: 1}}` with `['a', 'c']` set to 2 is `{a: {b: 1, c: 2}}`; nothing is mutated. */
const setAt = (target: InputObject, key: ReadonlyArray<string>, value: unknown): InputObject => {
  const [head, ...rest] = key
  if (head === undefined) return target
  return { ...target, [head]: rest.length === 0 ? value : setAt(objectOf(target[head]) ?? {}, rest, value) }
}

const getAt = (target: InputObject, key: ReadonlyArray<string>): unknown => {
  const [head, ...rest] = key
  if (head === undefined) return target
  const value = target[head]
  return rest.length === 0 ? value : getAt(objectOf(value) ?? {}, rest)
}

const parseJson = (options: { readonly text: string; readonly what: string; readonly operationId: string }) =>
  formats
    .parseJsonPayload(options.text)
    .pipe(
      Effect.mapError(error =>
        cliErrors.failure(
          `${options.what} is not JSON: ${error.message}`,
          `Pass JSON (quote it for the shell), or see the schema with \`mao ops describe ${options.operationId}\`.`,
          'invalid_value',
        ),
      ),
    )

/** `--input`: one JSON object (or `-` for stdin) the flags are applied on top of. */
const baseInput = (options: { readonly input: string | undefined; readonly operationId: string }) =>
  Effect.gen(function* () {
    if (options.input === undefined) return {}
    const text = yield* readInput(options.input)
    const parsed = yield* parseJson({ text: text.trim().length === 0 ? '{}' : text, what: '--input', operationId: options.operationId })
    const object = objectOf(parsed)
    if (object === undefined)
      return yield* cliErrors.failure('--input must be a JSON object', `Pass '{"key": "value"}', or use the flags \`--help\` lists.`, 'invalid_value')
    return object
  })

const valueOf = (options: { readonly field: FieldSpec; readonly raw: unknown; readonly operationId: string }) =>
  options.field.type === 'json' && typeof options.raw === 'string'
    ? parseJson({ text: options.raw, what: `--${options.field.flag}`, operationId: options.operationId })
    : Effect.succeed(options.raw)

/**
 * A positional argument arrives as text; an `integer`, `number` or `boolean` field gets the value its JSON Schema
 * expects (`mao pr-steward watch owner/repo 42` sends `number: 42`), so the kernel's decode sees the same input as a flag.
 */
const positionalValue = (options: { readonly field: FieldSpec; readonly text: string; readonly usage: string }) =>
  Effect.gen(function* () {
    const field = options.field
    if (field.type === 'integer' || field.type === 'number') {
      const value = options.text.trim() === '' ? Number.NaN : Number(options.text)
      if (Number.isFinite(value) && (field.type === 'number' || Number.isInteger(value))) return value
      return yield* cliErrors.failure(
        `<${field.flag}> must be ${field.type === 'integer' ? 'a whole number' : 'a number'}, not "${options.text}"`,
        `Pass a ${field.type === 'integer' ? 'whole number' : 'number'}: \`${options.usage} … <${field.flag}>\`; \`${options.usage} --help\` describes it.`,
        'invalid_value',
      )
    }
    if (field.type === 'boolean') {
      if (options.text === 'true' || options.text === 'false') return options.text === 'true'
      return yield* cliErrors.failure(
        `<${field.flag}> must be true or false, not "${options.text}"`,
        `Pass true or false; \`${options.usage} --help\` describes it.`,
        'invalid_value',
      )
    }
    return options.text
  })

/** The input a generated command sends: `--input`, then the flags, then the positional arguments (or their variables). */
export const generatedInput = (options: {
  readonly command: GeneratedCommand
  readonly values: ReadonlyArray<unknown>
  readonly positionals: ReadonlyArray<string | ReadonlyArray<string> | undefined>
  readonly input: string | undefined
}) =>
  Effect.gen(function* () {
    const command = options.command
    const operationId = command.exposed.operation
    const usage = `mao ${command.path.join(' ')}`
    const base = yield* baseInput({ input: options.input, operationId })
    const withFlags = yield* Effect.reduce(
      command.fields.map((field, index) => ({ field, raw: options.values[index] })),
      (): InputObject => base,
      (input, { field, raw }) =>
        raw === undefined ? Effect.succeed(input) : Effect.map(valueOf({ field, raw, operationId }), value => setAt(input, field.key, value)),
    )
    return yield* Effect.reduce(
      command.positionals.map((positional, index) => ({ positional, given: options.positionals[index] })),
      (): InputObject => withFlags,
      (current, { positional, given }) =>
        Effect.gen(function* () {
          const convert = (text: string) => positionalValue({ field: positional.field, text, usage })
          // An argument wins over the flag; the environment fills only what neither set (`MAO_THREAD_ID` in a turn).
          if (given !== undefined)
            return setAt(
              current,
              positional.field.key,
              typeof given === 'string' ? (positional.variadic ? [yield* convert(given)] : yield* convert(given)) : yield* Effect.forEach(given, convert),
            )
          if (positional.env === undefined || getAt(current, positional.field.key) !== undefined) return current
          const fromEnv = yield* Config.option(Config.String(positional.env)).pipe(Effect.orElseSucceed(() => Option.none<string>()))
          return Option.isNone(fromEnv) ? current : setAt(current, positional.field.key, yield* convert(fromEnv.value))
        }),
    )
  })

/**
 * A one-shot `mao` exits once the call returns, and work a mutation forked into the process dies with it: `mao backlog
 * start` answered a run id that was never recorded. A mutation with a boolean `wait` field therefore waits unless the
 * caller passes `--no-wait`.
 */
const waitByDefault = (command: GeneratedCommand, input: InputObject): InputObject =>
  !command.exposed.readOnly && input['wait'] === undefined && command.fields.some(field => field.type === 'boolean' && field.key.join('.') === 'wait')
    ? { ...input, wait: true }
    : input

/**
 * One generated command: the input from `--input`, the positional id and the flags; required fields checked with the
 * flag that sets them; destructive calls confirmed (`--yes`, or a y/n on a terminal); then one `invokeEncoded`, so the
 * kernel validates the input against the operation's Schema exactly as for MCP and agents.
 */
export const callGenerated = (options: {
  readonly command: GeneratedCommand
  readonly values: ReadonlyArray<unknown>
  /** One per `command.positionals`: a string, every remaining argument (variadic), or nothing. */
  readonly positionals: ReadonlyArray<string | ReadonlyArray<string> | undefined>
  readonly input: string | undefined
  readonly yes: boolean
}) =>
  Effect.gen(function* () {
    const command = options.command
    const operationId = command.exposed.operation
    const usage = `mao ${command.path.join(' ')}`
    const input = waitByDefault(command, yield* generatedInput(options))
    const missing = command.fields.filter(field => field.required && getAt(input, field.key) === undefined)
    if (missing.length > 0) {
      const argumentOf = (field: FieldSpec) => command.positionals.find(each => each.field.flag === field.flag)
      const spelled = (field: FieldSpec) => {
        const positional = argumentOf(field)
        return positional === undefined ? `--${field.flag}` : `<${field.flag}${positional.variadic ? '…' : ''}>`
      }
      const arguments_ = command.positionals.map(each => `<${each.field.flag}${each.variadic ? '…' : ''}>`).join(' ')
      const flags = missing.filter(field => argumentOf(field) === undefined).map(field => `--${field.flag} <${field.type}>`)
      return yield* cliErrors.failure(
        `${usage} needs ${missing.map(spelled).join(', ')}`,
        `Run \`${`${usage} ${arguments_}`.trim()}${flags.length === 0 ? '' : ` ${flags.join(' ')}`}\`, or pass the whole input with --input; \`${usage} --help\` lists every flag.`,
        'missing_required',
      )
    }
    const wanted = command.exposed.cli?.capabilities
    const capabilities = wanted === undefined ? undefined : knownCapabilities.filter(known => wanted.includes(known))
    if (command.destructive) {
      // An optional opt-in: the call without it changes nothing and answers what the confirmed one would do.
      const preview =
        command.previewFirst && !options.yes
          ? yield* withCliRuntime(
              ({ kernel }) => kernel.invokeEncoded(operationId, input).pipe(Effect.mapError(cliErrors.renderCommandError)),
              capabilities === undefined ? {} : { capabilities },
            )
          : undefined
      if (preview !== undefined) yield* Effect.flatMap(formats.prettyJson(preview), text => Effect.flatMap(Output, out => out.line(text)))
      const accepted = yield* confirm({
        yes: options.yes,
        question:
          preview === undefined ? `${operationId} ${JSON.stringify(input)}: ${command.exposed.description}` : `${operationId}: apply the preview above?`,
        unattended: { message: `${usage} is destructive and needs a confirmation`, hint: `Re-run with --yes once you are sure: \`${usage} … --yes\`.` },
      })
      if (!accepted) return yield* cliErrors.failure(`${operationId} was not called`, 'Nothing changed. Re-run with --yes to confirm.', 'not_applied')
    }
    const final = command.confirmKey === undefined ? input : setAt(input, [command.confirmKey], true)
    const spec = command.exposed.render
    const { output, rendered } = yield* withCliRuntime(
      ({ kernel }) =>
        Effect.gen(function* () {
          const output = yield* kernel.invokeEncoded(operationId, final).pipe(Effect.mapError(cliErrors.renderCommandError))
          if (spec === undefined || (yield* CliSettings).json) return { output, rendered: undefined }
          if (spec._tag !== 'Formatter') return { output, rendered: renderOutput({ spec, output, input: final }) }
          const formatted = yield* kernel
            .invokeEncoded(spec.operation, { operation: operationId, input: final, output })
            .pipe(Effect.flatMap(Schema.decodeUnknownEffect(RenderFormatterOutput)), Effect.mapError(cliErrors.renderError))
          return { output, rendered: renderedFromFormatter(formatted) }
        }),
      capabilities === undefined ? {} : { capabilities },
    )
    const out = yield* Output
    yield* render(
      output,
      rendered !== undefined
        ? Effect.forEach(rendered.lines, line => (line.status ? out.status(line.text) : out.line(line.text)), { discard: true })
        : typeof output === 'string'
          ? out.line(output)
          : Effect.flatMap(formats.prettyJson(output), text => out.line(text)),
    )
  })
