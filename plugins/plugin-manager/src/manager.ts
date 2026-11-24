import { type GenerationInfo, Kernel, type KernelShape } from '@maocode/kernel'
import { type BuiltinPlugin, type OnboardingStep, PluginControl, type PluginControlShape, type PluginManifest } from '@maocode/runtime'
import { Effect, FileSystem, Option, Path, Ref, Schema, SchemaIssue } from 'effect'
import {
  type ConfigIssue,
  type ConfigScope,
  type FileChange,
  type GenerationChange,
  type LockEntry,
  type Lockfile,
  type OnboardingStepStatus,
  Pack,
  type PluginSource,
  type PackPlugin,
  PluginConfigInvalid,
  type PluginDetail,
  PluginNotFound,
  PluginRequirementsMissing,
  type PluginStatus,
  type PluginSummary,
  type Requirement,
} from './contracts.ts'
import { CheckingOnboarding, harnessSteps, Onboarding } from './onboarding.ts'
import { builtinPacks } from './packs.ts'
import { Sources } from './sources.ts'
import { type JsonObject, Store } from './store.ts'

/** The manager's own built-in id; disabling it from itself would leave nothing to enable it again. */
export const managerId = 'plugin-manager'

type Manifest = Omit<PluginManifest, 'id'>

interface Known {
  readonly id: string
  readonly kind: 'builtin' | 'installed' | 'hot'
  readonly manifest: Manifest
  readonly description: string
  readonly source: string
  readonly builtin: BuiltinPlugin | undefined
  readonly lock: LockEntry | undefined
  /** Configured on in the merged config (hot plugins: always). */
  readonly configured: boolean
  /** Plugin ids in the generation this entry accounts for. */
  readonly members: ReadonlyArray<string>
}

const jsonSchemaOf = (codec: Schema.Top): Schema.Json => {
  const document = Schema.toJsonSchemaDocument(codec)
  const definitions = Object.keys(document.definitions).length === 0 ? {} : { $defs: document.definitions }
  return Option.getOrElse(Schema.decodeUnknownOption(Schema.Json)({ ...document.schema, ...definitions }), () => ({}))
}

const issuesOf = (issue: SchemaIssue.Issue): ReadonlyArray<ConfigIssue> =>
  SchemaIssue.makeFormatterStandardSchemaV1()(issue).issues.map(each => ({
    path: (each.path ?? []).map(segment => String(typeof segment === 'object' ? segment.key : segment)).join('.'),
    message: each.message,
  }))

const changeOf = (info: GenerationInfo): GenerationChange => ({ generation: info.id, ...info.changes })

const matchesOperation = (pattern: string, id: string) => (pattern.endsWith('.*') ? id.startsWith(pattern.slice(0, -1)) : pattern === id)

export interface ManagerOptions {
  /** Where relative local sources resolve (the project, else the current directory). */
  readonly cwd: string
}

export const makeManager = (options: ManagerOptions) =>
  Effect.gen(function* () {
    const control: PluginControlShape = yield* PluginControl
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const pluginsDirectory = path.join(control.home, 'plugins')
    const lockFile = path.join(control.home, 'plugins.lock.json')
    const packsDirectory = path.join(control.home, 'packs')
    const stagingDirectory = path.join(control.home, '.plugin-staging')
    /** Operation ids per plugin id, computed once per generation through `explain`. */
    const exposures = yield* Ref.make<Option.Option<{ readonly generation: number; readonly byPlugin: ReadonlyMap<string, ReadonlyArray<string>> }>>(
      Option.none(),
    )
    const manifests = new Map<string, Manifest>()

    const exposedBy = (kernel: KernelShape) =>
      Effect.gen(function* () {
        const generation = yield* kernel.generation
        const cached = yield* Ref.get(exposures)
        if (Option.isSome(cached) && cached.value.generation === generation.id) return cached.value.byPlugin
        const byPlugin = new Map<string, Array<string>>()
        for (const operation of yield* kernel.operations) {
          // An operation with a match key may not explain without an input; it is then attributed to nobody.
          const plan = yield* Effect.exit(kernel.explain(operation))
          if (plan._tag === 'Failure') continue
          const winner = plan.value.impl.winner
          const plugin = winner.slice(0, winner.lastIndexOf('/'))
          byPlugin.set(plugin, [...(byPlugin.get(plugin) ?? []), operation.id])
        }
        yield* Ref.set(exposures, Option.some({ generation: generation.id, byPlugin }))
        return byPlugin
      })

    const contentRoot = (id: string, entry: LockEntry) => path.join(pluginsDirectory, id, Store.contentDirectory(entry.integrity))

    const installedManifest = (id: string, entry: LockEntry) =>
      Effect.gen(function* () {
        const cached = manifests.get(entry.integrity)
        if (cached !== undefined) return cached
        const read = yield* Effect.option(Sources.readManifest(contentRoot(id, entry)))
        const manifest: Manifest = Option.getOrElse(read, () => ({ entry: entry.entry }))
        manifests.set(entry.integrity, manifest)
        return manifest
      })

    const collect = Effect.gen(function* () {
      const kernel = yield* Kernel
      const config = yield* control.read
      const active = yield* control.active
      const generation = yield* kernel.generation
      const lock = yield* Store.readLock(lockFile)
      const loadedIds = new Set(generation.plugins.map(plugin => plugin.id))
      const builtins: Array<Known> = control.catalog.map(entry => ({
        id: entry.id,
        kind: 'builtin',
        manifest: entry.manifest ?? {},
        description: entry.description,
        source: 'builtin',
        builtin: entry,
        lock: undefined,
        configured: config.plugins.builtin[entry.id]?.enabled ?? entry.enabledByDefault,
        members: active.members[entry.id] ?? [],
      }))
      const installedIds = [...new Set([...Object.keys(lock.plugins), ...Object.keys(config.plugins.installed)])].sort()
      const installed = yield* Effect.forEach(installedIds, id =>
        Effect.gen(function* () {
          const entry = lock.plugins[id]
          const manifest: Manifest = entry === undefined ? {} : yield* installedManifest(id, entry)
          return {
            id,
            kind: 'installed',
            manifest,
            description: manifest.description ?? '',
            source: entry === undefined ? 'not in plugins.lock.json' : Sources.describeSource(entry.source),
            builtin: undefined,
            lock: entry,
            configured: config.plugins.installed[id]?.enabled !== false,
            members: [id],
          } satisfies Known
        }),
      )
      const accounted = new Set([...builtins.flatMap(each => each.members), ...installedIds, ...active.base, 'plugin-host'])
      const hot: Array<Known> = generation.plugins
        .filter(plugin => !accounted.has(plugin.id))
        .map(plugin => ({
          id: plugin.id,
          kind: 'hot',
          manifest: {},
          description: 'A plugin file in a plugin directory.',
          source: 'plugin file',
          builtin: undefined,
          lock: undefined,
          configured: true,
          members: [plugin.id],
        }))
      const registered = new Set((yield* kernel.operations).map(operation => operation.id))
      return { kernel, config, active, generation, lock, loadedIds, registered, known: [...builtins, ...installed, ...hot] }
    })

    type Collected = Effect.Success<typeof collect>

    const find = (collected: Collected, id: string) =>
      Option.match(Option.fromNullishOr(collected.known.find(each => each.id === id)), {
        onNone: () =>
          Effect.fail(
            new PluginNotFound({
              id,
              message: `no plugin named ${id}`,
              hint: `\`mao plugins list\` shows every plugin; install one with \`mao plugins install <directory | git URL | npm:package>\`.`,
            }),
          ),
        onSome: Effect.succeed,
      })

    const statusOf = (collected: Collected, known: Known): PluginStatus => {
      if (!known.configured) return 'disabled'
      if (known.kind === 'installed' && !collected.active.hosting) return 'pending'
      const loaded = known.members.length > 0 && known.members.every(member => collected.loadedIds.has(member))
      return loaded ? 'enabled' : 'failed'
    }

    /** Requirements of `known` that are not met when `enabledIds` are the plugins configured on. */
    const missingOf = (collected: Collected, known: Known, enabledIds: ReadonlySet<string>): ReadonlyArray<Requirement> => {
      const requires = known.manifest.requires
      const plugins = (requires?.plugins ?? []).filter(id => !enabledIds.has(id))
      const declared = collected.known.filter(each => enabledIds.has(each.id)).flatMap(each => each.manifest.capabilities?.operations ?? [])
      const operations = (requires?.operations ?? []).filter(id => !collected.registered.has(id) && !declared.some(pattern => matchesOperation(pattern, id)))
      return [
        ...plugins.map((id): Requirement => {
          const target = collected.known.find(each => each.id === id)
          return {
            kind: 'plugin',
            id,
            fix: target === undefined ? `install it: mao plugins install <source of ${id}>` : `enable it: mao plugins enable ${id}`,
          }
        }),
        ...operations.map((id): Requirement => {
          const provider = collected.known.find(each => (each.manifest.capabilities?.operations ?? []).some(pattern => matchesOperation(pattern, id)))
          return {
            kind: 'operation',
            id,
            fix:
              provider === undefined
                ? `install a plugin that serves ${id} (mao plugins list shows what each one exposes)`
                : `enable ${provider.id}: mao plugins enable ${provider.id}`,
          }
        }),
      ]
    }

    const enabledSet = (collected: Collected) => new Set(collected.known.filter(each => each.configured).map(each => each.id))

    const stepsOf = (known: Known): ReadonlyArray<OnboardingStep> => known.manifest.onboarding ?? []

    const evaluate = (collected: Collected, plugin: string, steps: ReadonlyArray<OnboardingStep>) =>
      Effect.forEach(steps, step => Onboarding.evaluateStep(plugin, step, collected.registered), { concurrency: 'unbounded' })

    const configSchemaOf = (known: Known) =>
      Effect.gen(function* () {
        if (known.builtin !== undefined) return Option.fromNullishOr(known.builtin.configSchema)
        const exportName = known.manifest.config
        if (known.lock === undefined || exportName === undefined) return Option.none<Schema.Top>()
        const url = yield* path.toFileUrl(path.join(contentRoot(known.id, known.lock), known.lock.entry))
        const module: Readonly<Record<string, unknown>> = yield* Effect.tryPromise({
          try: () => import(url.href),
          catch: error => Store.failed(`the entry of ${known.id} could not be imported: ${String(error)}`, `Reinstall it: mao plugins update ${known.id}.`),
        })
        const value = module[exportName]
        return Schema.isSchema(value) ? Option.some(value) : Option.none<Schema.Top>()
      })

    const effectiveConfig = (collected: Collected, known: Known): Schema.Json | null =>
      (known.kind === 'builtin' ? collected.config.plugins.builtin[known.id]?.config : collected.config.plugins.installed[known.id]?.config) ?? null

    const summarize = (collected: Collected, known: Known, byPlugin: ReadonlyMap<string, ReadonlyArray<string>>) =>
      Effect.gen(function* () {
        const status = statusOf(collected, known)
        const served = known.members.flatMap(member => byPlugin.get(member) ?? [])
        const exposes = served.length > 0 ? served : (known.manifest.capabilities?.operations ?? [])
        const versions = collected.generation.plugins.filter(plugin => known.members.includes(plugin.id)).map(plugin => plugin.version)
        const diagnostics =
          status === 'failed'
            ? [
                ...collected.generation.diagnostics.filter(line => known.members.some(member => line.includes(member))),
                ...(known.kind === 'installed' ? [`${known.id} is enabled but not serving; mao plugins history shows why its file did not load`] : []),
              ]
            : status === 'pending'
              ? ['this process does not load plugin files (plugins.load is off); it loads in `mao serve` and plugin commands']
              : []
        const steps = status === 'enabled' && !(yield* CheckingOnboarding) ? yield* evaluate(collected, known.id, stepsOf(known)) : []
        const summary: PluginSummary = {
          id: known.id,
          name: known.manifest.name ?? known.id,
          description: known.description,
          kind: known.kind,
          status,
          version: known.lock?.version ?? known.manifest.version ?? versions[0] ?? null,
          source: known.source,
          exposes,
          permissions: known.manifest.capabilities?.permissions ?? [],
          missing: known.configured ? missingOf(collected, known, enabledSet(collected)) : [],
          configurable:
            known.builtin === undefined
              ? known.manifest.config !== undefined
              : known.builtin.configSchema !== undefined && !isEmptyStruct(known.builtin.configSchema),
          onboarding: steps.filter(step => step.status !== 'done' && !step.optional).length,
          diagnostics,
        }
        return { summary, steps }
      })

    const list = (input: { readonly query?: string | undefined }) =>
      Effect.gen(function* () {
        const collected = yield* collect
        const byPlugin = yield* exposedBy(collected.kernel)
        const query = input.query?.trim().toLowerCase() ?? ''
        const known =
          query === ''
            ? collected.known
            : collected.known.filter(each => `${each.id} ${each.manifest.name ?? ''} ${each.description}`.toLowerCase().includes(query))
        return yield* Effect.forEach(known, each => Effect.map(summarize(collected, each, byPlugin), result => result.summary))
      })

    const readScopeFile = (file: string | null) => (file === null ? Effect.succeedNone : Store.readJsonObject(file))

    const info = (input: { readonly id: string }) =>
      Effect.gen(function* () {
        const collected = yield* collect
        const known = yield* find(collected, input.id)
        const byPlugin = yield* exposedBy(collected.kernel)
        const { summary, steps } = yield* summarize(collected, known, byPlugin)
        const schema = yield* configSchemaOf(known)
        const section = known.kind === 'builtin' ? 'builtin' : 'installed'
        const scopeSettings = (file: Option.Option<JsonObject>) => {
          const settings: JsonObject = Option.match(file, { onNone: () => ({}), onSome: value => Store.pluginSettings(value, section, known.id) })
          const enabled = settings['enabled']
          return { enabled: typeof enabled === 'boolean' ? enabled : null, config: settings['config'] ?? null }
        }
        const trusted = yield* control.projectTrusted
        const detail: PluginDetail = {
          ...summary,
          config: effectiveConfig(collected, known),
          configSchema: Option.match(schema, { onNone: () => null, onSome: jsonSchemaOf }),
          settings: {
            installation: scopeSettings(yield* Store.readJsonObject(control.files.installation)),
            project: control.files.project === null || !trusted ? null : scopeSettings(yield* readScopeFile(control.files.project)),
          },
          requires: [...(known.manifest.requires?.plugins ?? []), ...(known.manifest.requires?.operations ?? [])],
          lock: known.lock ?? null,
          steps,
        }
        return detail
      })

    const scopeFile = (scope: ConfigScope | undefined) =>
      Effect.gen(function* () {
        if (scope !== 'project') return control.files.installation
        if (control.files.project === null)
          return yield* Store.failed('this runtime has no project', 'Run the command from the project directory, or use the installation scope.')
        if (!(yield* control.projectTrusted))
          return yield* Store.failed(
            'this project is not trusted, so its .maocode/config.json is not read',
            'Trust it first: mao trust (or the trust.grant operation).',
          )
        return control.files.project
      })

    interface Edit {
      readonly file: string
      readonly change: string
      readonly update: (config: JsonObject) => JsonObject
    }

    /**
     * Writes config edits, applies them as one generation, and puts every file back when the generation is rejected:
     * the files never describe plugins that are not serving.
     */
    const transact = (options: {
      readonly edits: ReadonlyArray<Edit>
      readonly extra?: ReadonlyArray<{ readonly file: string; readonly previous: Option.Option<string> }>
    }) =>
      Effect.gen(function* () {
        const previous = yield* Effect.forEach([...new Set(options.edits.map(edit => edit.file))], file =>
          Effect.map(Store.snapshot(file), text => ({ file, previous: text })),
        )
        const rollback = Effect.forEach([...previous, ...(options.extra ?? [])], each => Effect.ignore(Store.restore(each.file, each.previous)), {
          discard: true,
        })
        const written = Effect.gen(function* () {
          for (const edit of options.edits) {
            const current = Option.getOrElse(yield* Store.readJsonObject(edit.file), (): JsonObject => ({}))
            yield* Store.writeJson(edit.file, edit.update(current))
          }
          return yield* control.apply.pipe(Effect.mapError(error => Store.failed(error.message, error.hint)))
        })
        const info = yield* written.pipe(Effect.onError(() => rollback))
        yield* Ref.set(exposures, Option.none())
        const files: Array<FileChange> = options.edits.map(edit => Store.describeChange(edit.file, edit.change))
        return { info, files }
      })

    const settingEdit = (options: {
      readonly file: string
      readonly known: Known
      readonly key: 'enabled' | 'config'
      readonly value: Schema.Json | undefined
    }): Edit => ({
      file: options.file,
      change: `plugins.${options.known.kind === 'builtin' ? 'builtin' : 'installed'}.${options.known.id}.${options.key} ${options.value === undefined ? 'removed' : `= ${JSON.stringify(options.value)}`}`,
      update: config =>
        Store.withPluginSetting({
          config,
          section: options.known.kind === 'builtin' ? 'builtin' : 'installed',
          id: options.known.id,
          key: options.key,
          value: options.value,
        }),
    })

    const toggleable = (known: Known) =>
      known.kind === 'hot'
        ? Effect.fail(
            Store.failed(
              `${known.id} is a plugin file, not a built-in or installed plugin`,
              'Move its *.plugin.ts file out of the plugin directory to unload it, or plugins.revert to an earlier version.',
            ),
          )
        : Effect.void

    const setEnabled = (input: { readonly id: string; readonly scope?: ConfigScope | undefined; readonly enabled: boolean }) =>
      Effect.gen(function* () {
        const collected = yield* collect
        const known = yield* find(collected, input.id)
        yield* toggleable(known)
        if (!input.enabled && known.id === managerId)
          return yield* Store.failed(
            'the plugin manager cannot disable itself: nothing would be left to enable it again',
            `Set plugins.builtin.${managerId}.enabled to false in ${control.files.installation} by hand if you really want it off.`,
          )
        const enabled = enabledSet(collected)
        if (input.enabled) {
          enabled.add(known.id)
          const missing = missingOf(collected, known, enabled)
          if (missing.length > 0)
            return yield* new PluginRequirementsMissing({
              id: known.id,
              missing,
              message: `${known.id} needs ${missing.map(each => each.id).join(', ')}`,
              hint: missing.map(each => each.fix).join('; '),
            })
        } else {
          enabled.delete(known.id)
          const dependents = collected.known.filter(
            other => other.configured && other.id !== known.id && (other.manifest.requires?.plugins ?? []).includes(known.id),
          )
          if (dependents.length > 0)
            return yield* new PluginRequirementsMissing({
              id: known.id,
              missing: dependents.map(other => ({ kind: 'plugin', id: other.id, fix: `disable it first: mao plugins disable ${other.id}` })),
              message: `${dependents.map(other => other.id).join(', ')} require ${known.id}`,
              hint: dependents.map(other => `mao plugins disable ${other.id}`).join('; '),
            })
        }
        if (input.enabled) {
          // A plugin whose defaults are not a valid config (budgets needs its budgets) is configured first.
          const issues = yield* configIssues(known, effectiveConfig(collected, known) ?? {})
          if (issues !== undefined && issues.length > 0)
            return yield* new PluginConfigInvalid({
              id: known.id,
              issues,
              message: `${known.id} needs a config before it can be enabled: ${describeIssues(issues)}`,
              hint: `Configure it first (mao plugins configure ${known.id} '<json>'; mao plugins info ${known.id} --json shows the Schema), then enable it.`,
            })
        }
        const file = yield* scopeFile(input.scope)
        const result = yield* transact({ edits: [settingEdit({ file, known, key: 'enabled', value: input.enabled })] })
        return { id: known.id, files: result.files, generation: changeOf(result.info) }
      })

    /** The issues `config` has against the plugin's Schema; `undefined` when the plugin takes no configuration. */
    const configIssues = (known: Known, config: Schema.Json) =>
      Effect.gen(function* () {
        const schema = yield* configSchemaOf(known)
        if (Option.isNone(schema) || isEmptyStruct(schema.value)) return undefined
        const codec = Schema.make<Schema.Codec<unknown, unknown>>(schema.value.ast)
        const decoded = Schema.decodeUnknownExit(codec)(config, { onExcessProperty: 'error', errors: 'all' })
        if (decoded._tag === 'Success') return []
        const error = decoded.cause.reasons.find(reason => reason._tag === 'Fail')
        return error !== undefined && Schema.isSchemaError(error.error) ? issuesOf(error.error.issue) : [{ path: '', message: 'invalid' }]
      })

    const describeIssues = (issues: ReadonlyArray<ConfigIssue>) =>
      issues.map(issue => (issue.path === '' ? issue.message : `${issue.path}: ${issue.message}`)).join('; ')

    const validateConfig = (known: Known, config: Schema.Json) =>
      Effect.gen(function* () {
        const issues = yield* configIssues(known, config)
        if (issues === undefined)
          return yield* new PluginConfigInvalid({
            id: known.id,
            issues: [],
            message: `${known.id} takes no configuration`,
            hint: `Enable or disable it instead: mao plugins enable ${known.id}.`,
          })
        if (issues.length === 0) return
        return yield* new PluginConfigInvalid({
          id: known.id,
          issues,
          message: `the config of ${known.id} is invalid: ${describeIssues(issues)}`,
          hint: `\`mao plugins info ${known.id}\` shows the config Schema; fix the reported keys and try again.`,
        })
      })

    const configure = (input: { readonly id: string; readonly config: Schema.Json | null; readonly scope?: ConfigScope | undefined }) =>
      Effect.gen(function* () {
        const collected = yield* collect
        const known = yield* find(collected, input.id)
        yield* toggleable(known)
        if (input.config !== null) yield* validateConfig(known, input.config)
        const file = yield* scopeFile(input.scope)
        const result = yield* transact({ edits: [settingEdit({ file, known, key: 'config', value: input.config ?? undefined })] })
        return { id: known.id, files: result.files, generation: changeOf(result.info), config: input.config }
      })

    /** Fetches a source, copies its content to its content-addressed directory and returns the lock entry and shim. */
    const parse = (request: { readonly source: string; readonly path?: string | undefined }) =>
      Sources.parseSource({ source: request.source, path: request.path, cwd: options.cwd })

    const stage = (request: { readonly source: PluginSource; readonly pin?: LockEntry | undefined }) =>
      Effect.scoped(
        Effect.gen(function* () {
          yield* fs.makeDirectory(stagingDirectory, { recursive: true })
          const staging = yield* fs.makeTempDirectoryScoped({ directory: stagingDirectory })
          const parsed = request.source
          const fetched = yield* Sources.fetchSource({ source: parsed, stage: staging, pin: request.pin?.resolved })
          const manifest = yield* Sources.readManifest(fetched.root)
          const integrity = yield* Store.contentHash(fetched.root)
          if (request.pin !== undefined && request.pin.integrity !== integrity)
            return yield* Store.failed(
              `${manifest.id} fetched from ${Sources.describeSource(parsed)} has ${integrity}, but plugins.lock.json says ${request.pin.integrity}`,
              'The source changed under the same commit or version (a force-push, a republished package or an edited directory): review it, then `mao plugins update` to accept the new content.',
            )
          const entry: LockEntry = { source: parsed, resolved: fetched.resolved, integrity, version: manifest.version ?? '0.0.0', entry: manifest.entry }
          const target = path.join(pluginsDirectory, manifest.id, Store.contentDirectory(integrity))
          if (!(yield* fs.exists(target))) {
            const partial = `${target}.partial`
            yield* fs.remove(partial, { recursive: true, force: true })
            yield* Store.copyTree({ from: fetched.root, to: partial })
            yield* fs.rename(partial, target)
          }
          manifests.set(integrity, manifest)
          return { manifest, entry }
        }),
      ).pipe(
        Store.orFail('Check the source and the permissions of the maocode home directory.'),
        Effect.withSpan('plugin stage', { attributes: { source: request.source._tag } }),
      )

    const shimFile = (id: string) => path.join(pluginsDirectory, id, `${id}.plugin.ts`)

    const writeShim = (id: string, entry: LockEntry) =>
      fs.writeFileString(shimFile(id), Store.shimText({ id, entry, source: Sources.describeSource(entry.source) }))

    /** Puts staged plugins in place (shim + lock) and returns what to put back on failure. */
    const place = (staged: ReadonlyArray<{ readonly id: string; readonly entry: LockEntry }>) =>
      Effect.gen(function* () {
        const previous = [
          { file: lockFile, previous: yield* Store.snapshot(lockFile) },
          ...(yield* Effect.forEach(staged, each => Effect.map(Store.snapshot(shimFile(each.id)), text => ({ file: shimFile(each.id), previous: text })))),
        ]
        const lock: Lockfile = yield* Store.readLock(lockFile)
        yield* Store.writeLock(lockFile, { lockfileVersion: 1, plugins: { ...lock.plugins, ...Object.fromEntries(staged.map(each => [each.id, each.entry])) } })
        for (const each of staged) yield* writeShim(each.id, each.entry)
        return previous
      })

    const builtinIds = new Set(control.catalog.map(entry => entry.id))

    const installEdits = (staged: ReadonlyArray<{ readonly id: string }>, enable: boolean) =>
      staged.map((each): Edit => ({
        file: control.files.installation,
        change: `plugins.installed.${each.id}.enabled = ${enable}`,
        update: config => Store.withPluginSetting({ config, section: 'installed', id: each.id, key: 'enabled', value: enable }),
      }))

    const install = (input: { readonly source: string; readonly path?: string | undefined; readonly enable?: boolean | undefined }) =>
      Effect.gen(function* () {
        const staged = yield* stage({ source: yield* parse(input) })
        const id = staged.manifest.id
        if (builtinIds.has(id))
          return yield* Store.failed(
            `${id} is a built-in plugin id`,
            `Rename the plugin (the "id" of its manifest), or enable the built-in: mao plugins enable ${id}.`,
          )
        const collected = yield* collect
        const clash = collected.known.find(each => each.id === id && each.kind === 'hot')
        if (clash !== undefined) return yield* Store.failed(`a plugin file already defines ${id}`, 'Remove that *.plugin.ts file first, or rename the plugin.')
        const enable = input.enable ?? true
        if (enable) {
          const missing = missingOf(
            collected,
            {
              id,
              kind: 'installed',
              manifest: staged.manifest,
              description: '',
              source: '',
              builtin: undefined,
              lock: staged.entry,
              configured: true,
              members: [id],
            },
            new Set([...enabledSet(collected), id]),
          )
          if (missing.length > 0)
            return yield* new PluginRequirementsMissing({
              id,
              missing,
              message: `${id} needs ${missing.map(each => each.id).join(', ')}`,
              hint: `${missing.map(each => each.fix).join('; ')}; or install it disabled (enable: false) and enable it once they are there.`,
            })
        }
        const extra = yield* place([{ id, entry: staged.entry }])
        const result = yield* transact({ edits: installEdits([{ id }], enable), extra })
        const after = yield* collect
        const onboarding = enable ? yield* evaluate(after, id, staged.manifest.onboarding ?? []) : []
        return {
          id,
          version: staged.entry.version,
          lock: staged.entry,
          files: [Store.describeChange(lockFile, `${id}: ${staged.entry.integrity}`), Store.describeChange(shimFile(id), 'written'), ...result.files],
          generation: changeOf(result.info),
          onboarding,
        }
      })

    const installedEntries = (id: string | undefined) =>
      Effect.gen(function* () {
        const lock = yield* Store.readLock(lockFile)
        if (id === undefined) return Object.entries(lock.plugins)
        const entry = lock.plugins[id]
        if (entry === undefined)
          return yield* new PluginNotFound({
            id,
            message: `${id} is not an installed plugin`,
            hint: '`mao plugins list` shows the installed plugins (kind: installed).',
          })
        return [[id, entry] as const]
      })

    const update = (input: { readonly id?: string | undefined }) =>
      Effect.gen(function* () {
        const entries = yield* installedEntries(input.id)
        const results = yield* Effect.forEach(
          entries,
          ([id, entry]) =>
            Effect.map(stage({ source: entry.source }), staged => ({
              id,
              from: entry.integrity,
              to: staged.entry.integrity,
              changed: staged.entry.integrity !== entry.integrity,
              entry: staged.entry,
            })),
          { concurrency: 4 },
        )
        const changed = results.filter(each => each.changed)
        if (changed.length > 0) {
          const extra = yield* place(changed.map(each => ({ id: each.id, entry: each.entry })))
          yield* transact({ edits: [], extra })
        }
        return results.map(each => ({ id: each.id, from: each.from, to: each.to, changed: each.changed }))
      })

    const sync = Effect.gen(function* () {
      const lock = yield* Store.readLock(lockFile)
      const results: Array<{ readonly id: string; readonly integrity: string; readonly fetched: boolean }> = []
      for (const [id, entry] of Object.entries(lock.plugins)) {
        const present =
          (yield* fs.exists(contentRoot(id, entry))) &&
          (yield* Store.orFail('Check the plugin directory.')(Store.contentHash(contentRoot(id, entry)))) === entry.integrity
        if (!present) yield* stage({ source: entry.source, pin: entry })
        yield* writeShim(id, entry)
        results.push({ id, integrity: entry.integrity, fetched: !present })
      }
      const config = Option.getOrElse(yield* Store.readJsonObject(control.files.installation), (): JsonObject => ({}))
      const unknown = Object.keys(lock.plugins).filter(id => Object.keys(Store.pluginSettings(config, 'installed', id)).length === 0)
      yield* transact({
        edits: installEdits(
          unknown.map(id => ({ id })),
          true,
        ),
      })
      return results
    })

    const remove = (input: { readonly id: string }) =>
      Effect.gen(function* () {
        const lock = yield* Store.readLock(lockFile)
        const collected = yield* collect
        const known = collected.known.find(each => each.id === input.id && each.kind === 'installed')
        if (known === undefined || (lock.plugins[input.id] === undefined && collected.config.plugins.installed[input.id] === undefined))
          return yield* new PluginNotFound({
            id: input.id,
            message: `${input.id} is not an installed plugin`,
            hint: builtinIds.has(input.id)
              ? `Built-ins cannot be removed; disable it: mao plugins disable ${input.id}.`
              : '`mao plugins list` shows the installed plugins.',
          })
        const dependents = collected.known.filter(other => other.configured && (other.manifest.requires?.plugins ?? []).includes(input.id))
        if (dependents.length > 0)
          return yield* new PluginRequirementsMissing({
            id: input.id,
            missing: dependents.map(other => ({ kind: 'plugin', id: other.id, fix: `disable it first: mao plugins disable ${other.id}` })),
            message: `${dependents.map(other => other.id).join(', ')} require ${input.id}`,
            hint: dependents.map(other => `mao plugins disable ${other.id}`).join('; '),
          })
        const { [input.id]: _removed, ...rest } = lock.plugins
        const extra = [{ file: lockFile, previous: yield* Store.snapshot(lockFile) }]
        yield* Store.writeLock(lockFile, { lockfileVersion: 1, plugins: rest })
        const edits: Array<Edit> = [
          { file: control.files.installation, change: `plugins.installed.${input.id} removed`, update: config => Store.withoutInstalled(config, input.id) },
        ]
        const projectFile = control.files.project
        if (projectFile !== null && (yield* control.projectTrusted) && (yield* fs.exists(projectFile)))
          edits.push({ file: projectFile, change: `plugins.installed.${input.id} removed`, update: config => Store.withoutInstalled(config, input.id) })
        const result = yield* transact({ edits, extra })
        yield* fs.remove(path.join(pluginsDirectory, input.id), { recursive: true, force: true })
        return {
          id: input.id,
          files: [
            Store.describeChange(lockFile, `${input.id} removed`),
            Store.describeChange(path.join(pluginsDirectory, input.id), 'deleted'),
            ...result.files,
          ],
          generation: changeOf(result.info),
        }
      })

    const savedPacks = Effect.gen(function* () {
      if (!(yield* fs.exists(packsDirectory))) return []
      const names = (yield* fs.readDirectory(packsDirectory)).filter(name => name.endsWith('.json')).sort()
      return yield* Effect.forEach(names, name =>
        Effect.gen(function* () {
          const file = path.join(packsDirectory, name)
          return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Pack))(yield* fs.readFileString(file)).pipe(
            Effect.mapError(error => Store.failed(`${file} is not a valid pack: ${error.message}`, 'Fix it (packs.export writes a valid one) or remove it.')),
          )
        }),
      )
    })

    const allPacks = Effect.map(savedPacks, saved => [
      ...builtinPacks.map(pack => ({ pack, origin: 'builtin' as const })),
      ...saved.map(pack => ({ pack, origin: 'installation' as const })),
    ])

    const isApplied = (collected: Collected, pack: Pack) =>
      pack.plugins.every(plugin => {
        const known = collected.known.find(each => each.id === plugin.id)
        if (known === undefined || known.configured !== (plugin.enabled ?? true)) return false
        return plugin.config === undefined || JSON.stringify(effectiveConfig(collected, known)) === JSON.stringify(plugin.config)
      })

    const packsList = Effect.gen(function* () {
      const collected = yield* collect
      return (yield* allPacks).map(each => ({ ...each.pack, origin: each.origin, applied: isApplied(collected, each.pack) }))
    })

    const packsInstall = (input: { readonly name?: string | undefined; readonly pack?: Pack | undefined; readonly scope?: ConfigScope | undefined }) =>
      Effect.gen(function* () {
        const pack =
          input.pack ??
          (yield* Effect.map(allPacks, packs => packs.find(each => each.pack.name === input.name)?.pack)) ??
          (yield* Store.failed(`no pack named ${input.name ?? '(none given)'}`, '`mao packs list` shows the packs; pass a name or a pack document.'))
        const collected = yield* collect
        const toInstall = pack.plugins.filter(plugin => collected.known.every(each => each.id !== plugin.id))
        const unknown = toInstall.filter(plugin => plugin.source === undefined)
        if (unknown.length > 0)
          return yield* Store.failed(
            `${pack.name} needs ${unknown.map(plugin => plugin.id).join(', ')}, which this runtime does not have and the pack gives no source for`,
            'Add a "source" for them to the pack, install them first (mao plugins install), or use a runtime that ships them (the mao CLI has every capability built in).',
          )
        const staged = yield* Effect.forEach(
          toInstall,
          plugin =>
            Effect.gen(function* () {
              const result = yield* stage({ source: yield* parse({ source: plugin.source ?? '', path: plugin.path }) })
              if (result.manifest.id !== plugin.id)
                return yield* Store.failed(`${plugin.source} holds ${result.manifest.id}, not ${plugin.id}`, 'Fix the id or the source in the pack.')
              return { id: plugin.id, entry: result.entry, manifest: result.manifest }
            }),
          { concurrency: 4 },
        )
        const extra = staged.length === 0 ? [] : yield* place(staged)
        const file = yield* scopeFile(input.scope)
        const kindOf = (plugin: PackPlugin): Known =>
          collected.known.find(each => each.id === plugin.id) ?? {
            id: plugin.id,
            kind: 'installed',
            manifest: {},
            description: '',
            source: '',
            builtin: undefined,
            lock: undefined,
            configured: true,
            members: [],
          }
        const edits = pack.plugins.flatMap(plugin => {
          const known = kindOf(plugin)
          return [
            settingEdit({ file, known, key: 'enabled', value: plugin.enabled ?? true }),
            ...(plugin.config === undefined ? [] : [settingEdit({ file, known, key: 'config', value: plugin.config })]),
          ]
        })
        for (const plugin of pack.plugins) {
          const known = collected.known.find(each => each.id === plugin.id)
          if (plugin.config !== undefined && known !== undefined) yield* validateConfig(known, plugin.config)
        }
        const result = yield* transact({ edits, extra })
        return {
          pack: pack.name,
          installed: staged.map(each => each.id),
          enabled: pack.plugins.filter(plugin => plugin.enabled ?? true).map(plugin => plugin.id),
          configured: pack.plugins.filter(plugin => plugin.config !== undefined).map(plugin => plugin.id),
          files: result.files,
          generation: changeOf(result.info),
        }
      })

    const packsExport = (input: { readonly name: string; readonly description?: string | undefined; readonly plugins?: ReadonlyArray<string> | undefined }) =>
      Effect.gen(function* () {
        const collected = yield* collect
        const chosen = collected.known.filter(
          each => each.kind !== 'hot' && each.id !== managerId && (input.plugins === undefined ? each.configured : input.plugins.includes(each.id)),
        )
        const plugins = chosen.map((each): PackPlugin => {
          const config = effectiveConfig(collected, each)
          return {
            id: each.id,
            ...(each.lock === undefined ? {} : packSource(each.lock)),
            ...(each.configured ? {} : { enabled: false }),
            ...(config === null ? {} : { config }),
          }
        })
        const pack: Pack = { name: input.name, description: input.description ?? `Exported from ${control.home}`, plugins }
        return yield* Schema.decodeUnknownEffect(Pack)(pack).pipe(
          Effect.mapError(error => Store.failed(`the pack is invalid: ${error.message}`, 'Use a name of lower-case letters, digits, ".", "_" or "-".')),
        )
      })

    const onboarding = (input: { readonly plugin?: string | undefined }) =>
      Effect.gen(function* () {
        const collected = yield* collect
        const groups: Array<{ readonly plugin: string; readonly steps: ReadonlyArray<OnboardingStep> }> = [
          { plugin: 'harness', steps: harnessSteps },
          ...collected.known.filter(each => statusOf(collected, each) === 'enabled').map(each => ({ plugin: each.id, steps: stepsOf(each) })),
        ]
        if (input.plugin !== undefined && input.plugin !== 'harness') yield* find(collected, input.plugin)
        const selected = input.plugin === undefined ? groups : groups.filter(group => group.plugin === input.plugin)
        const steps: ReadonlyArray<OnboardingStepStatus> = (yield* Effect.forEach(selected, group => evaluate(collected, group.plugin, group.steps))).flat()
        return { complete: steps.every(step => step.optional || step.status === 'done'), steps }
      })

    return {
      list,
      info,
      install,
      update,
      sync,
      remove,
      enable: (input: { readonly id: string; readonly scope?: ConfigScope | undefined }) => setEnabled({ ...input, enabled: true }),
      disable: (input: { readonly id: string; readonly scope?: ConfigScope | undefined }) => setEnabled({ ...input, enabled: false }),
      configure,
      packsList,
      packsInstall,
      packsExport,
      onboarding,
    }
  })

/** The `source` (and `path`) a pack names so `packs.install` fetches the same plugin. */
const packSource = (entry: LockEntry): { readonly source: string; readonly path?: string } => {
  const source = entry.source
  switch (source._tag) {
    case 'Local':
      return { source: source.path }
    case 'Git':
      return { source: `git+${source.url}${source.ref === undefined ? '' : `#${source.ref}`}`, ...(source.path === undefined ? {} : { path: source.path }) }
    case 'Npm':
      return { source: `npm:${source.spec}` }
  }
}

const isEmptyStruct = (schema: Schema.Top) =>
  schema.ast._tag === 'Objects' && schema.ast.propertySignatures.length === 0 && schema.ast.indexSignatures.length === 0

export type Manager = Effect.Success<ReturnType<typeof makeManager>>
