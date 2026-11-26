import { pluginsHistory, pluginsRevert } from '@maocode/plugin-host'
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
  pluginsSync,
  pluginsUpdate,
  type Requirement,
} from '@maocode/plugin-manager/contracts'
import { Effect, Schema } from 'effect'
import { confirm } from '../confirm.ts'
import { exposedManifest } from '../exposed/manifest.ts'
import { exposedPlan } from '../exposed/plan.ts'
import { cliErrors } from '../errors.ts'
import { formats } from '../format.ts'
import { Output, render } from '../output.ts'
import { type CliEnvironment, type CliServices, withCliRuntime } from '../runtime.ts'
import { readInput } from '../stdin.ts'
import { runSteps } from './setup.ts'

/** `plugins.history` and `plugins.revert` need the hot-plugin host, so these commands load plugins once instead of `off`. */
const pluginHostProfile = { capabilities: [] as const, pluginLoad: 'once' as const }

/**
 * The manager sees every built-in this CLI ships (each capability on, as `chat` would load it) and the plugin files,
 * so `list` shows what a working session serves and `enable`/`disable` apply to a complete plugin set.
 */
const managerProfile = { pluginLoad: 'once' as const }

export const runPluginsHistory = () =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const history = yield* kernel.invoke(pluginsHistory, {}).pipe(Effect.mapError(cliErrors.renderError))
        yield* render(
          history,
          Effect.gen(function* () {
            if (history.length === 0) return yield* out.line('no plugin files have been loaded yet.')
            for (const entry of history) {
              const reason = entry.reason === undefined ? '' : ` — ${entry.reason}`
              const changed = entry.changed === undefined || entry.changed.length === 0 ? '' : ` (changed ${entry.changed.join(', ')})`
              yield* out.line(`#${entry.id}\t${formats.isoTime(entry.at)}\t${entry.status}${changed}${reason}`)
            }
          }),
        )
      }),
    pluginHostProfile,
  )

export const runPluginsRevert = (options: { readonly id: number; readonly restoreFiles: boolean }) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const outcome = yield* kernel.invoke(pluginsRevert, { to: options.id, restoreFiles: options.restoreFiles }).pipe(Effect.mapError(cliErrors.renderError))
        yield* out.line(yield* formats.prettyJson(outcome))
      }),
    pluginHostProfile,
  )

const glyphs: Readonly<Record<PluginSummary['status'], string>> = { enabled: '●', disabled: '○', failed: '✕', pending: '◌' }

const pad = (text: string, width: number) => (text.length >= width ? `${text} ` : text.padEnd(width))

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

const managed = <A, E>(use: (services: CliServices) => Effect.Effect<A, E, CliEnvironment>) =>
  withCliRuntime(services => use(services).pipe(Effect.mapError(cliErrors.renderError)), managerProfile)

const list = (options: { readonly query: string | undefined }) =>
  managed(({ kernel }) =>
    Effect.gen(function* () {
      const out = yield* Output
      const plugins = yield* kernel.invoke(pluginsList, options.query === undefined ? {} : { query: options.query })
      yield* render(
        plugins,
        Effect.gen(function* () {
          if (plugins.length === 0) return yield* out.line(`no plugin matches ${options.query ?? ''}`)
          const width = Math.max(...plugins.map(plugin => plugin.id.length)) + 2
          const versionWidth = Math.max(...plugins.map(plugin => (plugin.version ?? '-').length)) + 2
          for (const plugin of plugins) {
            const setup = plugin.onboarding === 0 ? '' : `  [${plugin.onboarding} setup step${plugin.onboarding === 1 ? '' : 's'}: mao setup]`
            yield* out.line(
              `${glyphs[plugin.status]} ${pad(plugin.id, width)}${pad(plugin.kind, 10)}${pad(plugin.version ?? '-', versionWidth)}${plugin.description}${setup}`,
            )
            for (const requirement of plugin.missing) yield* out.line(`    needs ${describeRequirement(requirement)}`)
            for (const line of plugin.diagnostics) yield* out.line(`    ${line}`)
          }
          yield* out.status(
            `${plugins.filter(plugin => plugin.status === 'enabled').length} of ${plugins.length} enabled; \`mao plugins info <id>\` for details`,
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

const info = (options: { readonly id: string }) =>
  managed(({ kernel }) =>
    Effect.gen(function* () {
      const out = yield* Output
      const info = yield* kernel.invoke(pluginsInfo, { id: options.id })
      // The CLI's clash policy, for this plugin's operations: which get no `mao` command (or alias), and why.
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

const permissions = (options: { readonly id: string | undefined }) =>
  managed(({ kernel }) =>
    Effect.gen(function* () {
      const out = yield* Output
      const rows = yield* kernel.invoke(pluginsPermissions, options.id === undefined ? {} : { id: options.id })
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
  options: { readonly source: string; readonly path: string | undefined; readonly disabled: boolean; readonly onboard: boolean } & GrantOptions,
) =>
  managed(({ kernel }) =>
    Effect.gen(function* () {
      const out = yield* Output
      const result = yield* withGrant(options, grant =>
        kernel.invoke(pluginsInstall, {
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
      if (options.onboard && result.onboarding.some(step => step.status !== 'done')) yield* runSteps({ kernel, plugin: result.id })
    }),
  )

const update = (options: { readonly id: string | undefined } & GrantOptions) =>
  managed(({ kernel }) =>
    Effect.gen(function* () {
      const out = yield* Output
      const results = yield* withGrant(options, grant =>
        kernel.invoke(pluginsUpdate, { ...(options.id === undefined ? {} : { id: options.id }), ...(grant.length === 0 ? {} : { grant }) }),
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

const sync = () =>
  managed(({ kernel }) =>
    Effect.gen(function* () {
      const out = yield* Output
      const results = yield* kernel.invoke(pluginsSync, {})
      yield* render(
        results,
        Effect.gen(function* () {
          if (results.length === 0) return yield* out.line('plugins.lock.json lists no plugins')
          for (const each of results) yield* out.line(`${each.id}: ${each.fetched ? 'fetched' : 'present'} ${each.integrity.slice(0, 19)}…`)
        }),
      )
    }),
  )

const remove = (options: { readonly id: string; readonly yes: boolean }) =>
  managed(({ kernel }) =>
    Effect.gen(function* () {
      const out = yield* Output
      const accepted = yield* confirm({
        yes: options.yes,
        question: `Remove ${options.id}? Its files, lock entry and settings are deleted.`,
        unattended: { message: `removing ${options.id} needs a confirmation`, hint: `Re-run \`mao plugins remove ${options.id} --yes\`.` },
      })
      if (!accepted) return yield* cliErrors.failure(`${options.id} stays installed`, `Run \`mao plugins disable ${options.id}\` to keep it but unload it.`)
      const result = yield* kernel.invoke(pluginsRemove, { id: options.id, confirm: true })
      yield* render(
        result,
        Effect.gen(function* () {
          yield* out.line(`removed ${result.id}`)
          yield* describeChanges(result.files, result.generation)
        }),
      )
    }),
  )

const toggle = (options: { readonly id: string; readonly project: boolean; readonly enabled: boolean } & GrantOptions) =>
  managed(({ kernel }) =>
    Effect.gen(function* () {
      const out = yield* Output
      const input = { id: options.id, ...(options.project ? { scope: 'project' as const } : {}) }
      const result = options.enabled
        ? yield* withGrant(options, grant => kernel.invoke(pluginsEnable, { ...input, ...(grant.length === 0 ? {} : { grant }) }))
        : yield* kernel.invoke(pluginsDisable, input)
      yield* render(
        result,
        Effect.gen(function* () {
          yield* out.line(`${options.enabled ? 'enabled' : 'disabled'} ${result.id}${options.project ? ' for this project' : ''}`)
          yield* describeChanges(result.files, result.generation)
        }),
      )
    }),
  )

const configure = (options: { readonly id: string; readonly config: string | undefined; readonly project: boolean; readonly reset: boolean }) =>
  managed(({ kernel }) =>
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
      const result = yield* kernel.invoke(pluginsConfigure, { id: options.id, config, ...(options.project ? { scope: 'project' as const } : {}) })
      yield* render(
        result,
        Effect.gen(function* () {
          yield* out.line(`configured ${result.id}${options.project ? ' for this project' : ''}`)
          yield* describeChanges(result.files, result.generation)
        }),
      )
    }),
  )

const onboarding = (options: { readonly id: string }) =>
  managed(({ kernel }) =>
    Effect.gen(function* () {
      const report = yield* kernel.invoke(onboardingStatus, { plugin: options.id })
      yield* render(report, nextSteps(report.steps))
    }),
  )

export const plugins = { list, info, permissions, install, update, sync, remove, toggle, configure, onboarding }
