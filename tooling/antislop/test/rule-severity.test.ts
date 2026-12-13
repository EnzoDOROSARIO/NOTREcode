import * as NodeServices from '@effect/platform-node/NodeServices'
import { it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { expect } from 'vitest'

/**
 * Every lint rule is `error` or `off` (owner, 2026-12-13): a warning nobody has to fix piles up (7,585 of them on that
 * day) and a cap file only slows the pile, so the warning ratchet (`tooling/lint-ratchet`) was deleted with the last warning.
 */

const Severity = Schema.Union([Schema.String, Schema.Number])
const RuleSetting = Schema.Union([Severity, Schema.NonEmptyArray(Schema.Json)])
const Rules = Schema.Record(Schema.String, RuleSetting)
const OxlintConfig = Schema.fromJsonString(
  Schema.Struct({
    categories: Schema.optional(Schema.Record(Schema.String, Severity)),
    rules: Rules,
    overrides: Schema.optional(Schema.Array(Schema.Struct({ files: Schema.Array(Schema.String), rules: Schema.optional(Rules) }))),
  }),
)

const severityOf = (setting: typeof RuleSetting.Type) => (Array.isArray(setting) ? setting[0] : setting)
const isWarn = (severity: typeof Schema.Json.Type) => severity === 'warn' || severity === 1

it.live('no oxlint or antislop rule is a warning, and no warning cap is left', () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = path.resolve(import.meta.dirname, '..', '..', '..')
    const config = yield* fs.readFileString(path.join(root, '.oxlintrc.json')).pipe(Effect.flatMap(Schema.decodeUnknownEffect(OxlintConfig)))
    const scopes = [{ scope: 'rules', rules: config.rules }, ...(config.overrides ?? []).map(override => ({ scope: `overrides ${override.files.join(', ')}`, rules: override.rules ?? {} }))]
    const warned = scopes.flatMap(({ scope, rules }) =>
      Object.entries(rules)
        .filter(([, setting]) => isWarn(severityOf(setting)))
        .map(([rule]) => `${scope}: ${rule}`),
    )
    const warnedCategories = Object.entries(config.categories ?? {})
      .filter(([, severity]) => isWarn(severity))
      .map(([category]) => `categories: ${category}`)
    expect([...warned, ...warnedCategories], 'make each rule "error" (fix its findings) or "off" (with the reason in the change)').toEqual([])

    expect(yield* fs.exists(path.join(root, 'tooling/lint-ratchet')), 'a warning cap is a warn rule by another name: fix the findings instead').toBe(false)
  }).pipe(Effect.provide(NodeServices.layer)),
)
