import { Schema } from 'effect'

/**
 * `<package dir>/features.json`: one feature list per plugin, written in the user's terms (like VISION.md) and linked
 * to the tests, screenshots and recordings that prove each line. `node --run features:check` decodes it once, then
 * checks every reference against the files on disk, the feature map's operations and VISION.md.
 */

const featureId = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9-]*$/u, { message: 'a feature id is lower-case letters, digits or "-", starting with a letter or digit' }),
)

const visionLine = Schema.String.check(Schema.isPattern(/^\d+\.\d+$/u, { message: 'a VISION.md line number, like "1.12"' }))

const file = Schema.String.check(Schema.isPattern(/^\S+$/u, { message: 'a repository path with no space' }))

/** What proves a feature. A web feature needs the desktop + phone pair: the pair is the rule, so a half pair is a finding. */
const Proof = Schema.Union([
  Schema.Struct({ kind: Schema.Literal('scene'), file, test: Schema.String }),
  Schema.Struct({ kind: Schema.Literal('unit'), file, test: Schema.String }),
  Schema.Struct({ kind: Schema.Literal('system'), file, test: Schema.String }),
  Schema.Struct({ kind: Schema.Literal('cli'), recording: file }),
  Schema.Struct({ kind: Schema.Literal('screenshot'), desktop: file, phone: Schema.optionalKey(file) }),
  Schema.Struct({ kind: Schema.Literal('periodic'), check: Schema.String }),
  Schema.Struct({ kind: Schema.Literal('debt'), id: Schema.String }),
])

/** How the scratch instance reaches the feature: `shot --feature <plugin>/<id>` walks it (chunk D). */
const Reach = Schema.Struct({
  at: Schema.String,
  expect: Schema.optionalKey(Schema.String),
  phoneTap: Schema.optionalKey(Schema.String),
})

const Surface = Schema.Literals(['web', 'cli', 'agent', 'mcp', 'tui', 'server'])

export const Feature = Schema.Struct({
  id: featureId,
  title: Schema.String,
  summary: Schema.String,
  surfaces: Schema.Array(Surface),
  operations: Schema.Array(Schema.String),
  settings: Schema.optionalKey(Schema.Array(Schema.String)),
  vision: Schema.optionalKey(Schema.Array(visionLine)),
  reach: Schema.optionalKey(Reach),
  proof: Schema.Array(Proof),
})
export type Feature = typeof Feature.Type

export const FeaturesFile = Schema.Struct({ plugin: featureId, features: Schema.NonEmptyArray(Feature) })
export type FeaturesFile = typeof FeaturesFile.Type

/**
 * One `features.json`, decoded with excess properties refused: a misspelt key (`proofs`, `surfaces:` with a colon)
 * fails here instead of silently dropping what the author meant.
 */
export const decodeFile = (text: string) => Schema.decodeUnknownEffect(Schema.fromJsonString(FeaturesFile))(text, { onExcessProperty: 'error', errors: 'all' })

/** `verification/features/caps.json`: the most `missing` findings a plugin may have. Absent means advisory. */
export const Caps = Schema.Record(Schema.String, Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)))
export type Caps = typeof Caps.Type

export const decodeCaps = (text: string) => Schema.decodeUnknownEffect(Schema.fromJsonString(Caps))(text)
