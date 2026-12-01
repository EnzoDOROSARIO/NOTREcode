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
import { cellWidth, padToWidth, truncateToWidth } from '@maocode/cli-plugin'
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

const glyphs = {
  enabled: '●',
  'settings-only': '·',
  disabled: '○',
  failed: '✕',
  pending: '◌',
} satisfies Readonly<Record<PluginSummary['status'], string>>
/** The same state in words: the glyph is a scan aid, so a row says what it means even where nothing is styled. */
const stateWords = {
  enabled: 'enabled',
  'settings-only': 'settings only',
  disabled: 'disabled',
  failed: 'failed',
  pending: 'pending',
} satisfies Record<PluginSummary['status'], string>

/**
 * How many columns a row may use: the terminal's own width, or 80 when stdout is not a terminal (a pipe reports none),
 * so what a script captures is as bounded as what a person reads.
 */
const frameWidth = Effect.gen(function* () {
  const terminal = yield* Terminal.Terminal
  const columns = yield* terminal.columns.pipe(Effect.orElseSucceed(() => 0))
  return columns > 0 ? columns : 80
})

/** One row's column widths, each the widest cell plus one space so two cells never touch. */
interface RowColumns {
  readonly id: number
  readonly kind: number
  readonly version: number
}

const widest = (cells: ReadonlyArray<string>): number => Math.max(...cells.map(cell => cellWidth(cell))) + 2

const versionOf = (plugin: PluginSummary): string => plugin.version ?? '-'

/**
 * Below this many columns a description is one or two words and reads worse than none, so that row leaves it whole to
 * `mao plugins info <id>`. `plugins discover` draws the same line higher (24) because its head is only an id and a state;
 * here the id, the kind, the version and the state take 58 cells of a pipe's 80, and a taller floor would print no
 * description anywhere.
 */
const descriptionRoom = 20

/**
 * One plugin on one line: the glyph, the id, where it comes from (`builtin`, `installed`, `hot`), its version, the state
 * in words and what the plugin does — the description is the only cell that yields, cut with `…` at the room the rest of
 * the row leaves it. A frame too narrow for the head moves the identity onto a second line instead of cutting an id or a
 * version; `mao plugins info <id>` (and `--json`) has the description whole.
 */
const rowLines = (plugin: PluginSummary, columns: RowColumns, frame: number): ReadonlyArray<string> => {
  const state = stateWords[plugin.status]
  const glyph = glyphs[plugin.status]
  const head = `${glyph} ${padToWidth(plugin.id, columns.id, 'left')}${padToWidth(plugin.kind, columns.kind, 'left')}${padToWidth(versionOf(plugin), columns.version, 'left')}${state}`
  if (cellWidth(head) > frame) return [`${glyph} ${plugin.id}  ${state}`, `    ${plugin.kind} ${versionOf(plugin)}`]
  // The space that separates the description from the state is part of the row, so what is left beside it is its room.
  const room = frame - cellWidth(head) - 1
  if (plugin.description === '' || room < descriptionRoom) return [head]
  return [`${head} ${truncateToWidth(plugin.description, room)}`]
}

/**
 * `plugins list` counts what the configuration asked for, not what is serving: a plugin whose file stopped loading is
 * still configured on, and its row already says `is enabled but not serving`. Summing it out read `0 of 1 enabled`
 * under a row that said the opposite. The count is the config's; what did not load gets its own clause.
 */
const notServing = (plugins: ReadonlyArray<PluginSummary>) => {
  const failed = plugins.filter(plugin => plugin.status === 'failed').length
  return failed === 0 ? '' : ` · ${failed} not serving`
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
          const configuredOn = plugins.filter(plugin => plugin.status !== 'disabled').length
          const setup = plugins.filter(plugin => plugin.onboarding > 0).length
          const unmet = plugins.filter(plugin => plugin.missing.length > 0).length
          yield* out.status(
            [
              `${configuredOn} of ${plugins.length} enabled${notServing(plugins)}`,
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

const projectTrustHint = (target: RemoteTarget) =>
  Effect.gen(function* () {
    const out = yield* Output
    yield* out.line(
      target._tag === 'Local'
        ? 'If the next command still shows the old value, run mao trust status, then mao trust in this project to review and load the changed config.'
        : 'If the next command still shows the old value, run mao trust status, then mao trust on the server in its project to review and load the changed config.',
    )
  })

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
          if (options.project) yield* projectTrustHint(options.target)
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
          if (options.project) yield* projectTrustHint(options.target)
        }),
      )
    }),
  )

const onboarding = (options: { readonly id: string; readonly target: RemoteTarget }) =>
  managedRemote(options.target, caller =>
    Effect.gen(function* () {
      const report = yield* caller.invoke(onboardingStatus, { plugin: options.id })
      const out = yield* Output
      yield* render(report, report.steps.length === 0 ? out.line(`No onboarding steps for ${options.id}.`) : nextSteps(report.steps))
    }),
  )

export const plugins = { list, info, permissions, install, update, remove, toggle, configure, onboarding }
