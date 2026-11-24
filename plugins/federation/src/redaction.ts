import { Config, Effect, Option, Schema } from 'effect'

/**
 * What leaves an installation through federation passes these rules: every string in a peer call's input, every peer
 * answer and every streamed element. `Secrets` is a built-in set of credential shapes; `Paths` replaces absolute
 * prefixes (the home directory by default); `Env` redacts the values of named environment variables; `Pattern` is any
 * regular expression.
 */
export const RedactionRule = Schema.Union([
  Schema.TaggedStruct('Secrets', {}),
  Schema.TaggedStruct('Paths', { prefixes: Schema.Array(Schema.NonEmptyString), replacement: Schema.optionalKey(Schema.String) }),
  Schema.TaggedStruct('Env', { names: Schema.Array(Schema.NonEmptyString) }),
  Schema.TaggedStruct('Pattern', {
    name: Schema.NonEmptyString,
    pattern: Schema.NonEmptyString,
    flags: Schema.optionalKey(Schema.String),
    replacement: Schema.optionalKey(Schema.String),
  }),
])
export type RedactionRule = typeof RedactionRule.Type

/** `federation.redaction` in the installation file. Default: on, with `Secrets` and the home directory as `~`. */
export const RedactionSettings = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  /** Replaces the default rules; `Secrets` and the home path are not added back. */
  rules: Schema.optionalKey(Schema.Array(RedactionRule)),
  /** Added to the default rules (or to `rules`). */
  extraRules: Schema.optionalKey(Schema.Array(RedactionRule)),
})
export type RedactionSettings = typeof RedactionSettings.Type

const secretShapes: ReadonlyArray<readonly [string, RegExp]> = [
  ['private-key', /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g],
  ['anthropic-key', /sk-ant-[A-Za-z0-9_-]{16,}/g],
  ['openai-key', /sk-(?:proj-)?[A-Za-z0-9_-]{20,}/g],
  ['github-token', /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}/g],
  ['aws-access-key', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g],
  ['slack-token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/g],
  ['bearer', /\b[Bb]earer\s+[A-Za-z0-9._~+/-]{16,}=*/g],
  ['jwt', /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g],
  ['assignment', /\b([A-Z][A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|API_KEY|PRIVATE_KEY)[A-Z0-9_]*)\s*=\s*['"]?[^\s'"]{6,}/g],
]

interface CompiledRule {
  readonly name: string
  readonly apply: (text: string) => { readonly text: string; readonly count: number }
}

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const replaceAll = (text: string, pattern: RegExp, replacement: string | ((match: string, ...groups: ReadonlyArray<string>) => string)) => {
  let count = 0
  const next = text.replace(pattern, (match: string, ...groups: ReadonlyArray<string>) => {
    count++
    return typeof replacement === 'string' ? replacement : replacement(match, ...groups)
  })
  return { text: next, count }
}

const literalRule = (name: string, values: ReadonlyArray<string>, replacement: string): CompiledRule | undefined => {
  const usable = values.filter(value => value.length >= 4).sort((left, right) => right.length - left.length)
  if (usable.length === 0) return undefined
  const pattern = new RegExp(usable.map(escapeRegExp).join('|'), 'g')
  return { name, apply: text => replaceAll(text, pattern, replacement) }
}

const compile = (rule: RedactionRule): Effect.Effect<ReadonlyArray<CompiledRule>> => {
  switch (rule._tag) {
    case 'Secrets':
      return Effect.succeed(
        secretShapes.map(([name, pattern]) => ({
          name: `secrets:${name}`,
          apply: (text: string) =>
            replaceAll(text, new RegExp(pattern.source, pattern.flags), (_match, ...groups) =>
              name === 'assignment' ? `${groups[0] ?? 'SECRET'}=[redacted:secret]` : `[redacted:${name}]`,
            ),
        })),
      )
    case 'Paths': {
      const compiled = literalRule('paths', rule.prefixes, rule.replacement ?? '~')
      return Effect.succeed(compiled === undefined ? [] : [compiled])
    }
    case 'Env':
      return Effect.gen(function* () {
        const values = yield* Effect.forEach(rule.names, name => Config.option(Config.String(name)).pipe(Effect.orElseSucceed(() => Option.none<string>())))
        const compiled = literalRule(
          'env',
          values.flatMap(value => (Option.isSome(value) ? [value.value] : [])),
          '[redacted:env]',
        )
        return compiled === undefined ? [] : [compiled]
      })
    case 'Pattern': {
      const flags = (rule.flags ?? 'g').includes('g') ? (rule.flags ?? 'g') : `${rule.flags ?? ''}g`
      const pattern = new RegExp(rule.pattern, flags)
      return Effect.succeed([
        { name: `pattern:${rule.name}`, apply: text => replaceAll(text, new RegExp(pattern.source, pattern.flags), rule.replacement ?? '[redacted]') },
      ])
    }
  }
}

export interface Redactor {
  readonly text: (text: string) => { readonly text: string; readonly redactions: number; readonly rules: ReadonlyArray<string> }
  /** Every string inside a JSON value, keys and `signature` values untouched. */
  readonly json: (value: Json) => Json
}

export type Json = typeof Schema.Json.Type

const walk = (value: Json, text: (input: string) => string): Json => {
  if (typeof value === 'string') return text(value)
  if (Array.isArray(value)) return value.map(each => walk(each, text))
  if (value !== null && typeof value === 'object') {
    const entries: Record<string, Json> = {}
    // Signatures are base64 over signed payloads: rewriting one would only break verification, never hide a secret.
    for (const [key, each] of Object.entries(value)) entries[key] = key === 'signature' ? each : walk(each, text)
    return entries
  }
  return value
}

const identity: Redactor = { text: text => ({ text, redactions: 0, rules: [] }), json: value => value }

/** Builds the redactor once at setup: env values are read then, so a rule cannot leak a value set later. */
export const makeRedactor = (settings: RedactionSettings | undefined): Effect.Effect<Redactor> =>
  Effect.gen(function* () {
    if (settings?.enabled === false) return identity
    const home = yield* Config.option(Config.String('HOME')).pipe(Effect.orElseSucceed(() => Option.none<string>()))
    const defaults: ReadonlyArray<RedactionRule> = [
      { _tag: 'Secrets' },
      ...(Option.isSome(home) && home.value.length > 1 ? [{ _tag: 'Paths' as const, prefixes: [home.value], replacement: '~' }] : []),
    ]
    const rules = [...(settings?.rules ?? defaults), ...(settings?.extraRules ?? [])]
    const compiled = (yield* Effect.forEach(rules, compile)).flat()
    const text = (input: string) => {
      let current = input
      let redactions = 0
      const fired: Array<string> = []
      for (const rule of compiled) {
        const result = rule.apply(current)
        if (result.count > 0) {
          redactions += result.count
          fired.push(rule.name)
          current = result.text
        }
      }
      return { text: current, redactions, rules: fired }
    }
    return { text, json: value => walk(value, input => text(input).text) }
  })
