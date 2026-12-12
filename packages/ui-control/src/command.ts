import { Effect, Schema } from 'effect'
import type { UiSnapshot } from './snapshot.ts'

/**
 * A UI command: what a user does to a surface, named once and driven by every adapter. WebMCP, the TUI MCP, a Playwright
 * test, a scene viewer and the palette all look a command up by id and run it here, so none of them knows how the surface
 * is built and each of them gets the same refusals. `defineUiCommand` is the one declaration a plugin writes.
 */

/** `area.verb`, the shape an operation id has: a command id reads the same in a log, a tool name and a test. */
const commandIdPattern = /^[a-z][a-z0-9]*(?:\.[a-z][a-z0-9]*)+$/u
/** The state paths `affects` names: `route`, `items.threads`, `composer.length`. */
const statePathPattern = /^[a-z][a-zA-Z0-9]*(?:\.[a-zA-Z0-9]+)*$/u

/**
 * A definition no controller could honor: a missing id, a path typo. It throws where the plugin is declared, carrying the
 * `hint` that names the fix, so the load failure a plugin author reads says what to write instead of what parsed wrong.
 */
export class UiCommandDefinitionError extends Schema.TaggedError<UiCommandDefinitionError>()('UiCommandDefinitionError', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/**
 * Who may run a command. `any` runs for a person and for an agent; `human` refuses an agent caller, for the action whose
 * consequence an agent may not decide on its own (accepting a review, granting a permission).
 */
const CommandAuthority = Schema.Literals(['any', 'human'])
type CommandAuthority = typeof CommandAuthority.Type

/**
 * Who is driving: a person at the surface, or an agent through WebMCP, the TUI MCP or a tool call. It travels with every
 * call, never on the controller, so one controller serves a human panel and an agent tool at once and decides both the
 * same way -- and so the refusal has a name to report.
 */
export const UiCaller = Schema.Union([
  Schema.Struct({ _tag: Schema.tag('human') }),
  Schema.Struct({ _tag: Schema.tag('agent'), name: Schema.String.check(Schema.isMinLength(1)) }),
])
export type UiCaller = typeof UiCaller.Type

/** Why a controller refused a call. Each maps to one recovery a driver can take instead of guessing. */
export const UiRefusalCode = Schema.Literals(['unknown-command', 'invalid-input', 'precondition', 'authority'])
export type UiRefusalCode = typeof UiRefusalCode.Type

/**
 * One refused call. It says which command, which caller, why, and what to do instead -- a driver that only sees this error
 * still has a next step, and a replay can compare the refusal with the recorded one.
 */
export class UiCommandRefused extends Schema.TaggedError<UiCommandRefused>()('UiCommandRefused', {
  code: UiRefusalCode,
  command: Schema.String,
  caller: UiCaller,
  message: Schema.String,
  hint: Schema.String,
}) {}

interface UiCommandDefinition<Input> {
  /** `area.verb`, unique on its surface. */
  readonly id: string
  /** What the user sees on the button, the palette row and the tool description. */
  readonly label: string
  /** The Schema the raw input decodes from, so a click, an MCP tool call and a Playwright call pass one contract. */
  readonly input: Schema.Codec<Input, unknown>
  /**
   * The precondition, read from the snapshot only: never the DOM, the clock or a kernel call. That is what lets
   * `commands()` report what the current frame permits without running anything, and what makes a refusal reproducible
   * in a replay.
   */
  readonly when?: (snapshot: UiSnapshot) => boolean
  readonly authority: CommandAuthority
  /**
   * The state paths the command changes: `route`, `items.threads`, `composer.length`. A controller checks its next frame
   * moved along these paths and raised the revision; a driver uses them to know what to re-read.
   */
  readonly affects: ReadonlyArray<string>
}

/** A declared command: its definition plus the two questions every adapter asks before running it. */
export interface UiCommand<Input = Schema.Json> extends UiCommandDefinition<Input> {
  /** Whether `caller` may run it: `human` commands refuse an agent. */
  readonly permits: (caller: UiCaller) => boolean
  /** Whether the current snapshot permits it: no `when` means always. */
  readonly allows: (snapshot: UiSnapshot) => boolean
}

const defined = (message: string, hint: string) => new UiCommandDefinitionError({ message, hint })

/**
 * Declare a UI command. It validates the id, every affected path and the authority here, at load, so a plugin with a typo
 * fails with the fix instead of at the first click.
 */
export const defineUiCommand = <Input>(definition: UiCommandDefinition<Input>): UiCommand<Input> => {
  if (!commandIdPattern.test(definition.id))
    throw defined(`\`${definition.id}\` is not a command id.`, 'Name it `area.verb` in lower-case ASCII, like `composer.submit` or `thread.open`.')
  if (definition.label.trim() === '') throw defined(`\`${definition.id}\` has no label.`, 'Give it the words its button shows.')
  if (definition.affects.length === 0)
    throw defined(
      `\`${definition.id}\` declares no affected path.`,
      'Name the state it changes, or delete the command: a command that changes nothing cannot be replayed.',
    )
  for (const path of definition.affects)
    if (!statePathPattern.test(path))
      throw defined(
        `\`${definition.id}\` affects \`${path}\`, which is not a state path.`,
        'Write a dotted path of ASCII words, like `route`, `items.threads` or `composer.length`.',
      )
  return {
    ...definition,
    affects: [...definition.affects],
    permits: caller => definition.authority === 'any' || caller._tag === 'human',
    allows: snapshot => definition.when === undefined || definition.when(snapshot),
  }
}

/**
 * The one decode every controller runs: the raw input a driver sent against the command's Schema, or a refusal that names
 * what the Schema wanted. A controller calls this before it checks `when`, the same order in every surface, so an invalid
 * input and an inapplicable command are never confused.
 */
export const decodeUiInput = <Input>(command: UiCommand<Input>, input: Schema.Json, caller: UiCaller): Effect.Effect<Input, UiCommandRefused> =>
  Schema.decodeUnknownEffect(command.input)(input).pipe(
    Effect.mapError(
      issue =>
        new UiCommandRefused({
          code: 'invalid-input',
          command: command.id,
          caller,
          message: `\`${command.id}\` refused the input: ${issue.message}`,
          hint: `Send the input \`${command.id}\` declares. Its Schema is the contract every driver shares; \`notre ops describe\` prints the shape of the operation behind it.`,
        }),
    ),
  )
