import { pluginsForget, pluginsRevert } from '@maocode/plugin-host'
import {
  type FileChange,
  type GenerationChange,
  onboardingStatus,
  type OnboardingStepStatus,
  type PluginSummary,
  pluginsConfigure,
  pluginsDisable,
  pluginsEnable,
  pluginsInfo,
  pluginsInstall,
  pluginsList,
  pluginsPermissions,
  type PluginPermissionsMissing,
  pluginsRemove,
  pluginsUpdate,
  type Requirement,
} from '@maocode/plugin-manager/contracts'
import { Kernel } from '@maocode/kernel'
import { Effect, Schema, Terminal } from 'effect'
import { type Caller, withCaller } from '../caller.ts'
import { confirm } from '../confirm.ts'
import { exposedManifest } from '../exposed/manifest.ts'
import { exposedPlan } from '../exposed/plan.ts'
import { cliErrors, type CliFailure } from '../errors.ts'
import { Output, render } from '../output.ts'
import type { RemoteTarget } from '../remote-flags.ts'
import { type CliEnvironment } from '../runtime.ts'
import { readInput } from '../stdin.ts'
import { runSteps } from './setup.ts'

/** `plugins.revert` needs the hot-plugin host, so this command loads plugins once instead of `off`. */
const pluginHostProfile = { capabilities: [] as const, pluginLoad: 'once' as const }

/**
 * The manager sees every built-in this CLI ships (each capability on, as `chat` would load it) and the plugin files,
 * so `list` shows what a working session serves and `enable`/`disable` apply to a complete plugin set.
 */
const managerProfile = { pluginLoad: 'once' as const }

/**
 * The history entry a revert goes back to, as `mao plugins history` prints it (`#4`) or as its bare number (`4`).
 * Anything else names the command that lists them: the argument used to be an integer, so the plugin id a person
 * reaches for first failed with the parse error rather than a sentence.
 */
const historyEntryId = (printed: string) =>
  Effect.gen(function* () {
    const digits = printed.startsWith('#') ? printed.slice(1) : printed
    const id = /^\d+$/u.test(digits) ? Number(digits) : Number.NaN
    if (Number.isSafeInteger(id) && id > 0) return id
    return yield* cliErrors.failure(
      `${printed} is not a history entry id`,
      'Run `mao plugins history` and pass the number it prints beside the version: `#4` or `4`.',
      'invalid_value',
    )
  })

export const runPluginsRevert = (options: { readonly id: string; readonly restoreFiles: boolean; readonly target: RemoteTarget }) =>
  Effect.gen(function* () {
    const id = yield* historyEntryId(options.id)
    yield* withCaller(options.target, pluginHostProfile, caller =>
      Effect.gen(function* () {
        const out = yield* Output
        const outcome = yield* caller.invoke(pluginsRevert, { to: id, restoreFiles: options.restoreFiles })
        yield* render(
          outcome,
          outcome._tag === 'Reverted'
            ? out.line(
                `reverted to version ${outcome.target ?? 'an earlier one'} (now version ${outcome.entry}, generation ${outcome.generation}): ${
                  outcome.plugins.length === 0 ? 'nothing changed' : outcome.plugins.join(', ')
                }`,
              )
            : out.line(outcome.reason),
        )
      }),
    )
  })

export const runPluginsForget = (target: RemoteTarget) =>
  withCaller(target, pluginHostProfile, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const result = yield* caller.invoke(pluginsForget, {})
      yield* render(
        result,
        result.forgotten === 0
          ? out.line('no rejected plugin version to forget')
          : out.line(`forgot ${result.forgotten} rejected plugin version(s); ${result.kept} version(s) left`),
      )
    }),
  )

const glyphs: Readonly<Record<PluginSummary['status'], string>> = {
  enabled: '●',
  'settings-only': '·',
  disabled: '○',
  failed: '✕',
  pending: '◌',
}
/** The same state in words: the glyph is a scan aid, so a row says what it means even where nothing is styled. */
const stateWords = {
  enabled: 'enabled',
  'settings-only': 'settings only',
  disabled: 'disabled',
  failed: 'failed',
  pending: 'pending',
} satisfies Record<PluginSummary['status'], string>

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

const isWide = (code: number): boolean =>
  (code >= 0x1100 && code <= 0x115f) ||
  (code >= 0x2e80 && code <= 0x303e) ||
  (code >= 0x3041 && code <= 0x33ff) ||
  (code >= 0x3400 && code <= 0x4dbf) ||
  (code >= 0x4e00 && code <= 0x9fff) ||
  (code >= 0xa000 && code <= 0xa4cf) ||
  (code >= 0xac00 && code <= 0xd7a3) ||
  (code >= 0xf900 && code <= 0xfaff) ||
  (code >= 0xfe30 && code <= 0xfe4f) ||
  (code >= 0xff00 && code <= 0xff60) ||
  (code >= 0xffe0 && code <= 0xffe6) ||
  (code >= 0x1f300 && code <= 0x1f64f) ||
  (code >= 0x1f900 && code <= 0x1f9ff) ||
  (code >= 0x20000 && code <= 0x3fffd)

/** Columns one grapheme takes: 0 for control and combining-only clusters, 2 for wide (CJK, emoji), else 1. */
const graphemeWidth = (grapheme: string): number => {
  const code = grapheme.codePointAt(0) ?? 0
  if (code < 0x20 || (code >= 0x7f && code < 0xa0)) return 0
  if (code >= 0x300 && code <= 0x36f) return 0
  if (grapheme.includes('\u{fe0f}')) return 2
  return isWide(code) ? 2 : 1
}

const graphemes = (text: string): ReadonlyArray<string> =>
  /^[\x20-\x7e]*$/u.test(text) ? text.split('') : Array.from(segmenter.segment(text), segment => segment.segment)

/** Terminal columns `text` takes: graphemes, not code units, so a row is measured in the cells a terminal draws. */
const textWidth = (text: string): number => {
  if (/^[\x20-\x7e]*$/u.test(text)) return text.length
  let width = 0
  for (const grapheme of graphemes(text)) width += graphemeWidth(grapheme)
  return width
}

/** Cuts `text` to `width` columns, ending with `…` when something was cut: display text only, never an id or a version. */
const truncateTo = (text: string, width: number): string => {
  if (width <= 0) return ''
  if (textWidth(text) <= width) return text
  let out = ''
  let used = 0
  for (const grapheme of graphemes(text)) {
    const next = graphemeWidth(grapheme)
    if (used + next > width - 1) break
    out += grapheme
    used += next
  }
  return `${out}…`
}

/** Pads a cell to `width` columns and never cuts it: a row's identity starts the next cell where the one above it did. */
const padTo = (text: string, width: number): string => `${text}${' '.repeat(Math.max(1, width - textWidth(text)))}`

/**
 * How many columns a row may use: the terminal's own width, or 80 when stdout is not a terminal (a pipe reports none),
 * so what a script captures is as bounded as what a person reads.
 */
const frameWidth = Effect.gen(function* () {
  const terminal = yield* Terminal.Terminal
  const columns = yield* terminal.columns.pipe(Effect.orElseSucceed(() => 0))
  return columns > 0 ? columns : 80
})

/**
 * A row measured in terminal cells, shared by the lists this file renders and the catalog in `discover.ts`: the measure
 * and the pad keep a column where the one above it was, the cut ends a display field with `…`, and the frame is what
 * every row must fit. Adapted from the TUI's `Text` (`apps/tui/src/render/text.ts`) rather than imported: the CLI does
 * not depend on `@maocode/tui`, and a list row needs no more than this.
 */
export class Row {
  static readonly width = textWidth
  static readonly pad = padTo
  static readonly truncate = truncateTo
  static readonly frame = frameWidth
}

/** One row's column widths, each the widest cell plus one space so two cells never touch. */
interface RowColumns {
  readonly id: number
  readonly kind: number
  readonly version: number
}

const widest = (cells: ReadonlyArray<string>): number => Math.max(...cells.map(cell => textWidth(cell))) + 2

const versionOf = (plugin: PluginSummary): string => plugin.version ?? '-'

/**
 * One plugin on one line: the glyph, the id, where it comes from (`builtin`, `installed`, `hot`), its version and the
 * state in words. A frame too narrow for that moves the identity onto a second line instead of cutting an id or a
 * version; what the plugin does stays in `mao plugins info <id>` (and in `--json`, whole).
 */
const rowLines = (plugin: PluginSummary, columns: RowColumns, frame: number): ReadonlyArray<string> => {
  const state = stateWords[plugin.status]
  const glyph = glyphs[plugin.status]
  const row = `${glyph} ${padTo(plugin.id, columns.id)}${padTo(plugin.kind, columns.kind)}${padTo(versionOf(plugin), columns.version)}${state}`
  if (textWidth(row) <= frame) return [row]
  return [`${glyph} ${plugin.id}  ${state}`, `    ${plugin.kind} ${versionOf(plugin)}`]
}

const describeGeneration = (generation: GenerationChange) => {
  const parts = [...generation.added.map(id => `+${id}`), ...generation.removed.map(id => `-${id}`), ...generation.changed.map(id => `~${id}`)]
  return `generation ${generation.generation}${parts.length === 0 ? ' (no plugin changed)' : `: ${parts.join(' ')}`}`
}

/** What a change wrote and what it loaded: every path shows what changed (golden rule 4). */
const describeChanges = (files: ReadonlyArray<FileChange>, generation: GenerationChange) =>
  Effect.gen(function* () {
    const out = yield* Output
    for (const file of files) yield* out.line(`  ${file.file}: ${file.change}`)
    yield* out.line(`  ${describeGeneration(generation)}`)
  })

/** A hand-written command that can make its calls on the installation's server (`--remote` / `--remote-url`). */
const managedRemote = <A, E = never>(target: RemoteTarget, use: (caller: Caller) => Effect.Effect<A, CliFailure | E, CliEnvironment>) =>
  withCaller(target, managerProfile, use)

/**
 * A plugin change boots the runtime anyway, so it also refreshes the generated-command manifest: the next `mao --help`
 * lists what the plugin added or removed, and help itself never has to boot (or write) again. A remote change runs on
 * another installation's server, whose own manifest follows there; this one is left alone.
 */
const managedRemoteChange = <A, E = never>(target: RemoteTarget, use: (caller: Caller) => Effect.Effect<A, CliFailure | E, CliEnvironment>) =>
  target._tag === 'Remote'
    ? managedRemote(target, use)
    : managedRemote(target, caller =>
        Effect.flatMap(use(caller), value =>
          Effect.flatMap(Kernel, kernel =>
            exposedManifest.refresh(kernel).pipe(
              Effect.catchCause(cause => Effect.logDebug('the CLI command manifest was not rewritten; the next command rebuilds it', cause)),
              Effect.as(value),
            ),
          ),
        ),
      )

const list = (options: { readonly query: string | undefined; readonly target: RemoteTarget }) =>
  managedRemote(options.target, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const plugins = yield* caller.invoke(pluginsList, options.query === undefined ? {} : { query: options.query })
      yield* render(
        plugins,
        Effect.gen(function* () {
          if (plugins.length === 0) return yield* out.line(`no plugin matches ${options.query ?? ''}`)
          const frame = yield* frameWidth
          const columns: RowColumns = {
            id: widest(plugins.map(plugin => plugin.id)),
            kind: widest(plugins.map(plugin => plugin.kind)),
            version: widest(plugins.map(versionOf)),
          }
          for (const plugin of plugins) {
            for (const line of rowLines(plugin, columns, frame)) yield* out.line(line)
            for (const requirement of plugin.missing) yield* out.line(`    needs ${describeRequirement(requirement)}`)
            for (const line of plugin.diagnostics) yield* out.line(`    ${line}`)
            if (plugin.onboarding > 0) yield* out.line(`    ${plugin.onboarding} setup step${plugin.onboarding === 1 ? '' : 's'} to go: mao setup`)
          }
          const serving = plugins.filter(plugin => plugin.status === 'enabled' || plugin.status === 'settings-only').length
          const setup = plugins.filter(plugin => plugin.onboarding > 0).length
          const unmet = plugins.filter(plugin => plugin.missing.length > 0).length
          yield* out.status(
            [
              `${serving} of ${plugins.length} enabled`,
              ...(setup === 0 ? [] : [`${setup} with setup steps to go: \`mao setup\``]),
              ...(unmet === 0 ? [] : [`${unmet} missing a requirement: \`mao plugins info <id>\``]),
              '`mao plugins info <id>` for one plugin',
            ].join('; '),
          )
        }),
      )
    }),
  )

/** `greeter: wants ^2.0.0, found 1.0.0 → fix`, or `greeter: fix` when the requirement has no version or resource amount. */
const describeRequirement = (requirement: Requirement) =>
  requirement.wanted === undefined
    ? `${requirement.id}: ${requirement.fix}`
    : `${requirement.id}: wants ${requirement.wanted}, found ${requirement.found ?? 'unknown'} → ${requirement.fix}`

const stepLine = (step: OnboardingStepStatus) =>
  `${step.status === 'done' ? '✓' : step.status === 'unavailable' ? '–' : '◻'} ${step.title}${step.optional ? ' (optional)' : ''}${step.status === 'done' ? '' : ` — ${step.hint}`}`

/**
 * One plugin. The clash-policy lines (`mao <path> dropped: …`) come from this CLI's own manifest, so they stay local:
 * over `--remote` they describe what this installation generates, which is also what the caller reads.
 */
const info = (options: { readonly id: string; readonly target: RemoteTarget }) =>
  managedRemote(options.target, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const kernel = yield* Kernel
      const info = yield* caller.invoke(pluginsInfo, { id: options.id })
      const operations = yield* exposedManifest.write(kernel).pipe(Effect.orElseSucceed(() => []))
      const dropped = exposedPlan
        .dropped({ operations })
        .filter(each => info.exposes.includes(each.operation))
        .map(each => `mao ${each.path} (${each.operation}${each.alias ? ', alias' : ''}) dropped: ${each.reason}; run it with ${each.fallback}`)
      const detail = dropped.length === 0 ? info : { ...info, diagnostics: [...info.diagnostics, ...dropped] }
      yield* render(
        detail,
        Effect.gen(function* () {
          yield* out.line(`${glyphs[detail.status]} ${detail.name} (${detail.id}) ${detail.version ?? ''}`.trimEnd())
          if (detail.description !== '') yield* out.line(detail.description)
          yield* out.line(`kind      ${detail.kind}`)
          yield* out.line(`status    ${detail.status}`)
          yield* out.line(`source    ${detail.source}`)
          if (detail.lock !== null)
            yield* out.line(`integrity ${detail.lock.integrity}${detail.lock.resolved.commit === undefined ? '' : ` @ ${detail.lock.resolved.commit}`}`)
          if (detail.exposes.length > 0) yield* out.line(`exposes   ${detail.exposes.join(', ')}`)
          if (detail.calls.length > 0) yield* out.line(`calls     ${detail.calls.join(', ')}`)
          if (detail.permissions.length > 0) yield* out.line(`uses      ${detail.permissions.join(', ')}`)
          if (detail.requires.length > 0) yield* out.line(`requires  ${detail.requires.join(', ')}`)
          for (const requirement of detail.missing) yield* out.line(`missing   ${describeRequirement(requirement)}`)
          const installation = detail.settings.installation
          yield* out.line(
            `installation config: enabled ${installation.enabled ?? 'default'}${installation.config === null ? '' : `, config ${JSON.stringify(installation.config)}`}`,
          )
          if (detail.settings.project !== null)
            yield* out.line(
              `project config: enabled ${detail.settings.project.enabled ?? 'default'}${detail.settings.project.config === null ? '' : `, config ${JSON.stringify(detail.settings.project.config)}`}`,
            )
          if (detail.configSchema !== null)
            yield* out.line(`config    ${detail.config === null ? '(defaults)' : JSON.stringify(detail.config)}; schema: mao plugins info ${detail.id} --json`)
          for (const step of detail.steps) yield* out.line(stepLine(step))
          for (const line of detail.diagnostics) yield* out.line(`! ${line}`)
        }),
      )
    }),
  )

interface GrantOptions {
  /** `--grant`, repeatable. */
  readonly grant: ReadonlyArray<string>
  /** `--yes`: accept what the plugin requests without asking. */
  readonly yes: boolean
}

/**
 * Runs a change with the permissions given on the command line; when the plugin requests more, lists them and asks once
 * (`--yes` accepts, a pipe or `--json` fails with the flags to pass), then runs it again with them granted.
 */
const withGrant = <A, E extends { readonly _tag: string }, R>(options: GrantOptions, change: (grant: ReadonlyArray<string>) => Effect.Effect<A, E, R>) =>
  change(options.grant).pipe(
    Effect.catchIf(
      (error): error is Extract<E, PluginPermissionsMissing> => error._tag === 'PluginPermissionsMissing',
      missing =>
        Effect.gen(function* () {
          const out = yield* Output
          yield* out.line(`${missing.id} asks for:`)
          for (const token of missing.missing) yield* out.line(`  ${token}`)
          const flags = missing.missing.map(token => `--grant '${token}'`).join(' ')
          const accepted = yield* confirm({
            yes: options.yes,
            question: `Grant ${missing.id} these permissions? It runs isolated with exactly what you grant.`,
            unattended: {
              message: `${missing.id} needs permissions that were not granted: ${missing.missing.join(', ')}`,
              hint: `Re-run with ${flags}, or --yes to accept them.`,
            },
          })
          if (!accepted) return yield* cliErrors.failure(`${missing.id} was not changed`, `Re-run with ${flags} once you accept them.`)
          return yield* change([...options.grant, ...missing.missing])
        }),
    ),
  )

const permissions = (options: { readonly id: string | undefined; readonly target: RemoteTarget }) =>
  managedRemote(options.target, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const rows = yield* caller.invoke(pluginsPermissions, options.id === undefined ? {} : { id: options.id })
      yield* render(
        rows,
        Effect.gen(function* () {
          const shown = options.id === undefined ? rows.filter(row => row.kind !== 'builtin') : rows
          if (shown.length === 0) return yield* out.line('no installed plugins or plugin files; built-ins run in-process (mao plugins permissions <id>)')
          for (const row of shown) {
            yield* out.line(`${row.id}\t${row.tier}\t${row.kind}`)
            for (const token of row.granted) yield* out.line(`  granted  ${token}`)
            for (const token of row.missing) yield* out.line(`  missing  ${token}`)
            yield* out.line(`  ${row.note}`)
          }
        }),
      )
    }),
  )

const nextSteps = (steps: ReadonlyArray<OnboardingStepStatus>) =>
  Effect.gen(function* () {
    const out = yield* Output
    const pending = steps.filter(step => step.status !== 'done')
    if (pending.length === 0) return
    yield* out.line('setup:')
    for (const step of pending) yield* out.line(`  ${stepLine(step)}`)
    yield* out.status('run `mao setup` to go through them')
  })

const install = (
  options: { readonly source: string; readonly path: string | undefined; readonly disabled: boolean; readonly onboard: boolean } & GrantOptions & {
      readonly target: RemoteTarget
    },
) =>
  managedRemoteChange(options.target, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const result = yield* withGrant(options, grant =>
        caller.invokeTyped(pluginsInstall, {
          source: options.source,
          ...(options.path === undefined ? {} : { path: options.path }),
          ...(options.disabled ? { enable: false } : {}),
          ...(grant.length === 0 ? {} : { grant }),
        }),
      )
      yield* render(
        result,
        Effect.gen(function* () {
          yield* out.line(`installed ${result.id} ${result.version} (${result.lock.integrity.slice(0, 19)}…)${options.disabled ? ', disabled' : ''}`)
          yield* describeChanges(result.files, result.generation)
          if (!options.onboard) yield* nextSteps(result.onboarding)
        }),
      )
      if (options.onboard && result.onboarding.some(step => step.status !== 'done')) yield* walkOnboarding(caller, result.id)
    }),
  )

/**
 * The steps after an install: the prompts and answers stay on the terminal's side, and each step's operation runs where
 * `--remote` pointed (the caller's own kernel here, the installation's server there).
 */
const walkOnboarding = (caller: Caller, plugin: string) => runSteps({ calls: caller, plugin })

const update = (options: { readonly id: string | undefined; readonly target: RemoteTarget } & GrantOptions) =>
  managedRemoteChange(options.target, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const results = yield* withGrant(options, grant =>
        caller.invokeTyped(pluginsUpdate, { ...(options.id === undefined ? {} : { id: options.id }), ...(grant.length === 0 ? {} : { grant }) }),
      )
      yield* render(
        results,
        Effect.gen(function* () {
          if (results.length === 0) return yield* out.line('no installed plugins to update')
          for (const each of results)
            yield* out.line(each.changed ? `${each.id}: ${each.from.slice(0, 19)}… → ${each.to.slice(0, 19)}…` : `${each.id}: up to date`)
        }),
      )
    }),
  )

const remove = (options: { readonly id: string; readonly yes: boolean; readonly target: RemoteTarget }) =>
  managedRemoteChange(options.target, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      // Ask whether the plugin exists before asking to confirm: a failed install rolls its files back, and answering
      // "removing hello needs a confirmation" for something `plugins list` does not show was two answers that disagreed.
      yield* caller.invoke(pluginsInfo, { id: options.id })
      const accepted = yield* confirm({
        yes: options.yes,
        question: `Remove ${options.id}? Its files, lock entry and settings are deleted.`,
        unattended: { message: `removing ${options.id} needs a confirmation`, hint: `Re-run \`mao plugins remove ${options.id} --yes\`.` },
      })
      if (!accepted) return yield* cliErrors.failure(`${options.id} stays installed`, `Run \`mao plugins disable ${options.id}\` to keep it but unload it.`)
      const result = yield* caller.invoke(pluginsRemove, { id: options.id, confirm: true } as const)
      yield* render(
        result,
        Effect.gen(function* () {
          yield* out.line(`removed ${result.id}`)
          yield* describeChanges(result.files, result.generation)
        }),
      )
    }),
  )

const toggle = (options: { readonly id: string; readonly project: boolean; readonly enabled: boolean } & GrantOptions & { readonly target: RemoteTarget }) =>
  managedRemoteChange(options.target, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const input = { id: options.id, ...(options.project ? { scope: 'project' as const } : {}) }
      const result = options.enabled
        ? yield* withGrant(options, grant => caller.invokeTyped(pluginsEnable, { ...input, ...(grant.length === 0 ? {} : { grant }) }))
        : yield* caller.invoke(pluginsDisable, input)
      yield* render(
        result,
        Effect.gen(function* () {
          yield* out.line(`${options.enabled ? 'enabled' : 'disabled'} ${result.id}${options.project ? ' for this project' : ''}`)
          yield* describeChanges(result.files, result.generation)
        }),
      )
    }),
  )

const configure = (options: {
  readonly id: string
  readonly config: string | undefined
  readonly project: boolean
  readonly reset: boolean
  readonly target: RemoteTarget
}) =>
  managedRemote(options.target, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      if (!options.reset && options.config === undefined)
        return yield* cliErrors.failure(
          `no config given for ${options.id}`,
          `Pass the config as JSON (or - for stdin), or --reset for the defaults; \`mao plugins info ${options.id} --json\` shows its configSchema.`,
          'missing_required',
        )
      const text = options.reset ? 'null' : yield* readInput(options.config ?? '')
      const config = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.NullOr(Schema.Json)))(text).pipe(
        Effect.mapError(error =>
          cliErrors.failure(
            `the config is not JSON: ${error.message}`,
            'Quote it for the shell: mao plugins configure <id> \'{"key":"value"}\'.',
            'invalid_value',
          ),
        ),
      )
      const result = yield* caller.invoke(pluginsConfigure, { id: options.id, config, ...(options.project ? { scope: 'project' as const } : {}) })
      yield* render(
        result,
        Effect.gen(function* () {
          yield* out.line(`configured ${result.id}${options.project ? ' for this project' : ''}`)
          yield* describeChanges(result.files, result.generation)
        }),
      )
    }),
  )

const onboarding = (options: { readonly id: string; readonly target: RemoteTarget }) =>
  managedRemote(options.target, caller =>
    Effect.gen(function* () {
      const report = yield* caller.invoke(onboardingStatus, { plugin: options.id })
      yield* render(report, nextSteps(report.steps))
    }),
  )

export const plugins = { list, info, permissions, install, update, remove, toggle, configure, onboarding }
