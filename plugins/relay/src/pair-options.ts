import { Option } from 'effect'

/**
 * `mao pair --scope`: named exposure presets for a device, so the owner grants a capability set instead of remembering
 * operation ids. A value that is not a preset is passed through as an exposure entry (`@default`, `@admin`, an operation
 * id), so `--scope shell.run,fs.write` stays possible.
 *
 * The presets grow from the smallest: `view` reads, `drive` is today's default phone, `ui` adds running and steering
 * agents, `admin` administers the installation. Direct tool access (`shell.run`, `fs.*`) is not a preset: list the
 * operation ids with `--expose`, because the tool set is whatever the plugins expose in the current generation.
 * Approvals are not implied by any preset: a device approves runs only when the owner also passed `--approve`, because an
 * approval is the owner's answer to the device's own action.
 */
const presets = ['view', 'drive', 'ui', 'admin'] as const
type Preset = (typeof presets)[number]

/**
 * What a viewer may call: the reads of threads, messages, runs and boards, plus `devices.self` so the device can name and
 * revoke itself. No other mutation: a viewer neither posts, steers nor approves.
 */
const viewOperations: ReadonlyArray<string> = [
  'runtime.info',
  'operations.list',
  'operations.contracts',
  'operations.explain',
  'threads.list',
  'threads.get',
  'threads.watch',
  'threads.search',
  'threads.tree',
  'threads.diff',
  'threads.access',
  'messages.list',
  'messages.watch',
  'presence.list',
  'runs.list',
  'runs.get',
  'runs.watch',
  'runs.kinds',
  'runs.timeline',
  'runs.children',
  'runs.record',
  'runs.diffRecords',
  'agents.list',
  'agents.read',
  'agent.events',
  'agent.context',
  'models.list',
  'tools.list',
  'tools.search',
  'inbox.list',
  'inbox.watch',
  'inbox.counts',
  'goals.list',
  'goals.watch',
  'reviews.list',
  'reviews.get',
  'backlog.list',
  'backlog.get',
  'backlog.watch',
  'tasks.list',
  'tasks.get',
  'usage.report',
  'decisions.recent',
  'plugins.list',
  'plugins.info',
  'skills.list',
  'skills.get',
  'devices.self',
]

const presetExposures = {
  view: viewOperations,
  drive: ['@default'],
  ui: ['@default', '@ui'],
  admin: ['@default', '@ui', '@admin'],
} satisfies Record<Preset, ReadonlyArray<string>>

const isPreset = (value: string): value is Preset => presets.some(preset => preset === value)

/**
 * The exposure entries a `--scope` value (comma-separated presets, groups or operation ids) grants. Empty input keeps
 * the historical default, `@default`.
 */
const exposeOfScope = (scope: string | undefined): ReadonlyArray<string> => {
  const entries = (scope ?? '')
    .split(',')
    .map(entry => entry.trim())
    .filter(entry => entry.length > 0)
  if (entries.length === 0) return ['@default']
  const expanded = entries.flatMap(entry => (isPreset(entry) ? presetExposures[entry] : [entry]))
  return [...new Set(expanded)]
}

const durationUnits = new Map<string, number>([
  ['s', 1],
  ['m', 60],
  ['h', 3_600],
  ['d', 86_400],
])

/**
 * `--expires` as seconds: `90` (seconds), `30m`, `2h`, `7d`, or a combination like `1d12h`. `undefined` for a device
 * that never expires; a malformed value returns `'invalid'` so the caller can refuse it with a hint.
 */
const parseExpires = (expires: string | undefined): number | undefined | 'invalid' => {
  if (expires === undefined) return undefined
  const text = expires.trim().toLowerCase()
  if (text === 'never' || text === 'off') return undefined
  if (/^\d+$/.test(text)) return Number(text)
  const parts = text.match(/\d+[smhd]/g)
  if (parts === null || parts.join('') !== text) return 'invalid'
  return parts.reduce((total, part) => total + Number(part.slice(0, -1)) * (durationUnits.get(part.at(-1) ?? 's') ?? 1), 0)
}

/** The bounds `devicesPair.deviceTtlSeconds` enforces, restated so the CLI refuses before the kernel decodes. */
const ttlBounds = { minimum: 60, maximum: 31_536_000 } as const

/** Why a `--expires` value was refused, or `None` when it is acceptable. */
const ttlProblem = (seconds: number | undefined | 'invalid'): Option.Option<string> => {
  if (seconds === 'invalid') return Option.some('--expires takes seconds or a duration like 30m, 2h or 7d')
  if (seconds === undefined) return Option.none()
  if (seconds < ttlBounds.minimum) return Option.some(`--expires must be at least ${ttlBounds.minimum}s (one minute)`)
  if (seconds > ttlBounds.maximum) return Option.some('--expires must be at most 365d')
  return Option.none()
}

/** The `mao pair` grant vocabulary: scope presets to exposure entries, and a device lifetime to seconds. */
export class PairOptions {
  static readonly presets = presets
  static readonly ttlBounds = ttlBounds
  static readonly exposeOf = exposeOfScope
  static readonly parseExpires = parseExpires
  static readonly ttlProblem = ttlProblem
}
