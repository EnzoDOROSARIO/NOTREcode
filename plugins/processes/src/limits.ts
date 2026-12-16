/* oxlint-disable antislop/no-export-bag -- one spawn-limits seam: the config Schemas, the matcher and the guard results another plugin reads. */
import { Schema } from 'effect'

/**
 * Per-command limits for processes notrecode spawns or that its threads own. A command limit matches a program or leading
 * words (`tsrs`, `vitest`, `pnpm install`), counts the matching processes attributed to notrecode, and refuses or queues
 * a spawn past `max` so duplicates never pile up (2026-12-16: eleven tsrs servers and several local vitest runs on M4).
 */
export const CommandLimit = Schema.Struct({
  command: Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(200)).annotate({
    description: 'Program or leading words to match, e.g. `tsrs`, `vitest` or `pnpm install`. Case-insensitive, matched on words.',
  }),
  max: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1000 })).annotate({
    description: 'How many matching processes may run at once.',
  }),
  mode: Schema.optionalKey(Schema.Literals(['refuse', 'queue'])).annotate({
    description: 'What a spawn does when the limit is full: `refuse` fails at once (default), `queue` waits up to `waitMs` for a slot.',
  }),
  waitMs: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 600_000 }))).annotate({
    description: 'How long `queue` waits for a slot before refusing. Default 60 000 ms.',
  }),
})
export type CommandLimit = typeof CommandLimit.Type

export const ResolvedCommandLimit = Schema.Struct({
  command: Schema.String,
  max: Schema.Int,
  mode: Schema.Literals(['refuse', 'queue']),
  waitMs: Schema.Int,
})
export type ResolvedCommandLimit = typeof ResolvedCommandLimit.Type

export const GuardAcquireInput = Schema.Struct({
  command: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4000)),
  processName: Schema.optionalKey(Schema.String),
})
export type GuardAcquireInput = typeof GuardAcquireInput.Type

export const GuardAcquireResult = Schema.Union([
  Schema.TaggedStruct('Granted', {
    ticket: Schema.String,
    reused: Schema.Boolean,
    limit: ResolvedCommandLimit,
    running: Schema.Int,
  }),
  Schema.TaggedStruct('Unlimited', {}),
  Schema.TaggedStruct('Refused', {
    command: Schema.String,
    limit: ResolvedCommandLimit,
    running: Schema.Int,
    reason: Schema.Literals(['limit', 'wait-timeout']),
    message: Schema.String,
    hint: Schema.String,
  }),
])
export type GuardAcquireResult = typeof GuardAcquireResult.Type

export const GuardReleaseInput = Schema.Struct({
  ticket: Schema.optionalKey(Schema.String),
  processName: Schema.optionalKey(Schema.String),
})
export type GuardReleaseInput = typeof GuardReleaseInput.Type

const defaultMode = 'refuse' as const
const defaultWaitMs = 60_000

const resolve = (entries: ReadonlyArray<CommandLimit>): ReadonlyArray<ResolvedCommandLimit> =>
  entries.map(entry => ({
    command: entry.command,
    max: entry.max,
    mode: entry.mode ?? defaultMode,
    waitMs: entry.waitMs ?? defaultWaitMs,
  }))

const tokensOf = (line: string) =>
  line
    .trim()
    .split(/\s+/u)
    .map(token => token.replace(/^['"]+|['"]+$/gu, ''))
    .filter(token => token.length > 0)

/** The last path segment without a JavaScript extension, lowercased: `/x/node_modules/.bin/vitest` and `vitest.mjs` both read `vitest`. */
const wordOf = (token: string) => {
  const base = token.split('/').at(-1) ?? token
  return base.replace(/\.(m?js|cjs)$/u, '').toLowerCase()
}

const shellWords = new Set(['sh', 'bash', 'zsh', 'dash'])
const runtimeWords = new Set(['node', 'bun', 'deno'])
const packageManagerWords = new Set(['pnpm', 'npm', 'yarn', 'npx', 'bunx', 'corepack'])
const execSubcommands = new Set(['exec', 'dlx', 'x'])

/** Where the command actually starts in a normalized word list: the program itself, a script after node, or a subcommand after a package manager. */
const commandStarts = (words: ReadonlyArray<string>): ReadonlyArray<number> => {
  const starts = new Set<number>([0])
  const first = words[0]
  if (first === undefined) return []
  if (runtimeWords.has(first) || packageManagerWords.has(first)) {
    const next = words.findIndex((word, index) => index > 0 && !word.startsWith('-'))
    if (next !== -1) {
      starts.add(next)
      if (packageManagerWords.has(first) && execSubcommands.has(words[next] ?? '')) {
        const after = words.findIndex((word, index) => index > next && !word.startsWith('-'))
        if (after !== -1) starts.add(after)
      }
    }
  }
  return [...starts]
}

/** True when the pattern's words appear as a contiguous run at a command position (program, node script, package-manager subcommand, shell `-c`). */
const commandMatches = (commandLine: string, pattern: string): boolean => {
  const words = tokensOf(commandLine).map(wordOf)
  const wanted = tokensOf(pattern).map(wordOf)
  if (wanted.length === 0) return false
  if (shellWords.has(words[0] ?? '')) {
    const dashC = words.indexOf('-c')
    if (dashC !== -1 && commandMatches(words.slice(dashC + 1).join(' '), pattern)) return true
  }
  return commandStarts(words).some(index => index + wanted.length <= words.length && wanted.every((word, offset) => words[index + offset] === word))
}

/** The first configured limit that matches the command line, if any. */
const match = (commandLine: string, limits: ReadonlyArray<ResolvedCommandLimit>): ResolvedCommandLimit | undefined =>
  limits.find(limit => commandMatches(commandLine, limit.command))

export const SpawnLimits = {
  CommandLimit,
  ResolvedCommandLimit,
  GuardAcquireInput,
  GuardAcquireResult,
  GuardReleaseInput,
  defaults: { mode: defaultMode, waitMs: defaultWaitMs },
  resolve,
  match,
  commandMatches,
}
