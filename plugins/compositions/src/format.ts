import { bands, strengths } from '@notrecode/kernel/contribution'
import { participantKinds, scopeLevels } from '@notrecode/kernel/vocabulary'
import { Effect, Schema } from 'effect'

/**
 * The declarative composition format (`notrecode.composition`, version 1): how a person or an agent wires contributions
 * without writing a plugin. A document lists rules on existing contributions (enable/disable, band, before/after,
 * strength, overrides, scope), per-operation options, and `use` entries that instantiate building blocks plugins provide.
 * JSON or YAML; the same Schema decodes both, so a file, an `operations.configure` call and an agent proposal are one shape.
 */

const compositionFormat = 'notrecode.composition'

const Band = Schema.Literals(bands)
const Strength = Schema.Literals(strengths)
export const ScopeRefSchema = Schema.Struct({ level: Schema.Literals(scopeLevels), id: Schema.NonEmptyString })

const ContributionId = Schema.String.check(
  Schema.isPattern(/^[^/\s]+\/\S+$/u, { message: 'a contribution id is "<plugin>/<name>", as operations.explain lists it' }),
)

/** One rule on a contribution other plugins registered. Omitted fields keep what the plugin declared. */
export const ContributionRule = Schema.Struct({
  contribution: ContributionId,
  /** Limits the rule to one operation; omitted applies it wherever the contribution is registered (a cross-cutting one). */
  operation: Schema.optionalKey(Schema.NonEmptyString),
  enabled: Schema.optionalKey(Schema.Boolean),
  /** Why: shown in `operations.explain` next to a disabled contribution and in the history. */
  reason: Schema.optionalKey(Schema.String),
  band: Schema.optionalKey(Band),
  before: Schema.optionalKey(Schema.Array(ContributionId)),
  after: Schema.optionalKey(Schema.Array(ContributionId)),
  strength: Schema.optionalKey(Strength),
  overrides: Schema.optionalKey(Schema.Array(ContributionId)),
  /** `null` makes a scoped contribution installation-wide. */
  scope: Schema.optionalKey(Schema.NullOr(ScopeRefSchema)),
})
export type ContributionRule = typeof ContributionRule.Type

const OperationSettings = Schema.Struct({
  /** Options the operation's contributions read with `operations.options`. */
  options: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
})

export const BlockPhase = Schema.Literals(['admit', 'prepare', 'finalize', 'observe'])
export type BlockPhase = typeof BlockPhase.Type

const BlockName = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,62}$/u, { message: 'a block name is lower-case letters, digits and "-"' }))

/** A building block a plugin provides (`compositions.blocks` lists them), instantiated as a contribution `compositions/<name>`. */
export const BlockUse = Schema.Struct({
  block: Schema.NonEmptyString,
  name: BlockName,
  operation: Schema.NonEmptyString,
  phase: BlockPhase,
  band: Schema.optionalKey(Band),
  before: Schema.optionalKey(Schema.Array(ContributionId)),
  after: Schema.optionalKey(Schema.Array(ContributionId)),
  /** Applies only to these match keys (tool names) or this participant kind. */
  match: Schema.optionalKey(
    Schema.Struct({ keys: Schema.optionalKey(Schema.Array(Schema.String)), participant: Schema.optionalKey(Schema.Literals(participantKinds)) }),
  ),
  /** The block's parameters, decoded with the block's own Schema. */
  with: Schema.optionalKey(Schema.Json),
})
export type BlockUse = typeof BlockUse.Type

export const CompositionDocument = Schema.Struct({
  format: Schema.Literal(compositionFormat),
  version: Schema.Literal(1),
  description: Schema.optionalKey(Schema.String),
  contributions: Schema.optionalKey(Schema.Array(ContributionRule)),
  operations: Schema.optionalKey(Schema.Record(Schema.String, OperationSettings)),
  use: Schema.optionalKey(Schema.Array(BlockUse)),
})
export type CompositionDocument = typeof CompositionDocument.Type

export const emptyComposition: CompositionDocument = { format: compositionFormat, version: 1 }

export class CompositionFormatError extends Schema.TaggedError<CompositionFormatError>()('CompositionFormatError', {
  message: Schema.String,
  hint: Schema.String,
}) {}

const decodeDocument = Schema.decodeUnknownEffect(CompositionDocument)

const decodeJsonText = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json))

/** The YAML parser's value, checked for JSON shape before `decodeDocument` sees it (a YAML-only value such as a date is refused here). */
const decodeJsonValue = Schema.decodeUnknownSync(Schema.Json)

/** Decodes a composition from JSON or YAML text (`.json`, `.yaml`, `.yml`); the file name only picks the parser. */
export const parseComposition = (options: { readonly text: string; readonly file: string }) =>
  Effect.gen(function* () {
    const yaml = /\.ya?ml$/iu.test(options.file)
    // The YAML parser loads only for a `.yaml` composition, never at boot (plans/03-harness.md "Performance budgets").
    // Its import is a rejected promise when the package is missing from the installation, which is this file's error.
    const parseYaml = yaml
      ? (yield* Effect.tryPromise({
          try: () => import('yaml'),
          catch: cause =>
            new CompositionFormatError({
              message: `${options.file} needs the YAML parser, which this installation cannot evaluate: ${cause instanceof Error ? cause.message : String(cause)}`,
              hint: 'Rewrite the composition as JSON (`.json`), or reinstall the NOTREcode packages (`pnpm install`) so `yaml` is there.',
            }),
        })).parse
      : undefined
    // The parser's value is JSON-shaped; `decodeDocument` is what turns it into a `CompositionDocument`, or says why not.
    const raw = yield* Effect.try({
      try: (): typeof Schema.Json.Type => (parseYaml === undefined ? decodeJsonText(options.text) : decodeJsonValue(parseYaml(options.text))),
      catch: error =>
        new CompositionFormatError({
          message: `${options.file} is not valid ${yaml ? 'YAML' : 'JSON'}: ${error instanceof Error ? error.message : String(error)}`,
          hint: 'Fix the syntax; `notre compositions resolve` lists every file it read and why one was skipped.',
        }),
    })
    return yield* decodeDocument(raw).pipe(
      Effect.mapError(
        error =>
          new CompositionFormatError({
            message: `${options.file} is not a ${compositionFormat} document: ${error.message}`,
            hint: `Start from \`{ "format": "${compositionFormat}", "version": 1 }\`; the README of @notrecode/compositions documents every field.`,
          }),
      ),
    )
  })

/** A stable key for a rule: one contribution, optionally on one operation. */
export const ruleKey = (rule: { readonly contribution: string; readonly operation?: string | undefined }) => `${rule.contribution}@${rule.operation ?? '*'}`
