/* oxlint-disable antislop/no-export-bag -- the planning seam: main and the tests share the shard-count planner, project file filter and duration parser. */
import { Record, Schema } from 'effect'

/**
 * How many shards a baseline run plans. The system project takes about 40 recorded seconds per file on one Vitest
 * worker, so a shard running `--maxWorkers=2` spends two file-seconds per wall second: a 15-minute shard holds about
 * 1 800 recorded seconds. Recorded durations (a Vitest results.json or the plain path/ms table main-system keeps) size
 * the split when they cover files; a file with no record costs the project's fallback seconds, and a checkout with no
 * record at all is sized by its file count alone.
 */
const shardTargetSeconds = 15 * 60
const shardWorkersPerShard = 2

const fallbackSeconds = (project: string) => {
  switch (project) {
    case 'system':
      return 40
    case 'acceptance':
      return 20
    case 'unit':
      return 3
    default:
      return 10
  }
}

/** The test files one project owns, from the workspace inventory: what shard-count sizing counts. */
export const projectFiles = (project: string, files: ReadonlyArray<string>): ReadonlyArray<string> => {
  if (project === 'system')
    return files.filter(
      file =>
        file.endsWith('.system.test.ts') ||
        /^poc\/[^/]+\/test\/[^/]+\.test\.ts$/u.test(file) ||
        /^(packages|plugins|apps|deploy|docs|tooling|verification)\/[^/]+\/test\/.*\.system\.test\.ts$/u.test(file),
    )
  if (project === 'acceptance') return files.filter(file => /^verification\/acceptance\/test\/.*\.test\.ts$/u.test(file))
  if (project === 'unit') return files.filter(file => file.endsWith('.test.ts') && !file.endsWith('.system.test.ts'))
  return files
}

export const planShardCount = (input: {
  readonly project: string
  readonly files: ReadonlyArray<string>
  readonly durations?: Readonly<Record<string, number>> | undefined
  readonly targetSeconds?: number | undefined
  readonly workersPerShard?: number | undefined
}): number => {
  const count = input.files.length
  if (count === 0) return 1
  const fallback = fallbackSeconds(input.project)
  const durations = input.durations ?? {}
  const recorded = input.files.reduce((sum, file) => sum + (Object.hasOwn(durations, file) ? (durations[file] ?? 0) : fallback), 0)
  const target = (input.targetSeconds ?? shardTargetSeconds) * (input.workersPerShard ?? shardWorkersPerShard)
  const shards = target > 0 ? Math.ceil(recorded / target) : 1
  return Math.min(count, Math.max(1, shards))
}

const vitestResults = Schema.Struct({
  projects: Schema.Record(
    Schema.String,
    Schema.Struct({
      files: Schema.Record(Schema.String, Schema.Struct({ duration: Schema.Number })),
    }),
  ),
})

/** Recorded seconds per test file, keyed by checkout-relative path. */
export type FileDurations = Readonly<Record<string, number>>

/** Durations in SECONDS per test file, from a Vitest results.json or `path<TAB>ms` lines. Unreadable input is empty. */
export const parseDurations = (input: { readonly text: string; readonly project: string }): FileDurations => {
  const text = input.text.trim()
  if (text === '') return {}
  if (text.startsWith('{')) {
    const decoded = Schema.decodeUnknownResult(Schema.fromJsonString(vitestResults))(text)
    if (decoded._tag === 'Failure') return {}
    const files = decoded.success.projects[input.project]?.files ?? {}
    return Record.map(files, entry => entry.duration / 1000)
  }
  const durations: { [file: string]: number } = {}
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (trimmed === '') continue
    const parts = trimmed.split(/\s+/u)
    const millis = Number(parts.at(-1))
    const file = parts.length >= 2 ? parts.slice(0, -1).join(' ') : ''
    if (file !== '' && Number.isFinite(millis) && millis >= 0) durations[file] = millis / 1000
  }

  return durations
}
