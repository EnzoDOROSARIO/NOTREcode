import {
  ConfigLayers,
  type ConfigStoreShape,
  type ConfigTarget,
  distributionProfile,
  type JsonObject,
  type ProfileConfig,
  type ResolvedProfile,
  UserProfileFile,
  UserProfiles,
} from '@maocode/runtime'
import { Effect, Option, Schema } from 'effect'
import { ConfigConfirmationRequired, ConfigImportInvalid, ConfigValueInvalid } from './contracts.ts'
import { ConfigShare, SecretReferences } from './portable.ts'
import {
  type ProfileDetail,
  type ProfileExport,
  type ProfileList,
  type ProfilePlace,
  ProfileRefused,
  type ProfileRow,
  type ProfileSource,
  ProfileUnknown,
  type ProfileWritten,
} from './profile-contracts.ts'
import type { ProfileDiffRow } from './profile-diff.ts'
import type { SettingsRegistry } from './registry.ts'
import { ConfigDocument, type FileLayer, type Layers, type ProfileLayer, resolveSetting, validateDocument } from './resolve.ts'

import { ConfigAccess, type ConfigService } from './service.ts'

export interface ProfileServiceOptions {
  readonly config: ConfigService
  readonly registry: SettingsRegistry
  readonly store: ConfigStoreShape
  /** The runtime's project; `null` when it runs without one. */
  readonly project: string | null
  readonly projectActive: (project: string) => Effect.Effect<boolean>
  readonly env: (name: string) => string | undefined
  /** `packs.list` through the kernel, when the plugin manager serves it. */
  readonly packs: Effect.Effect<Schema.Json | null>
}

const sharePrefix = 'maoprofile1.'

const JsonRecord = Schema.Record(Schema.String, Schema.Json)
const toJson = (value: unknown) => Effect.orDie(Schema.decodeUnknownEffect(JsonRecord)(value))

const decodeProfile = Schema.decodeUnknownEffect(UserProfileFile)
const decodeOptions = { onExcessProperty: 'error', errors: 'all' } as const

const PackRows = Schema.Array(
  Schema.Struct({
    name: Schema.String,
    plugins: Schema.Array(Schema.Struct({ id: Schema.String, config: Schema.optionalKey(Schema.Json) })),
  }),
)

const emptyLayer = (location: string): FileLayer => ({ document: {}, location, active: true })

/** One reason a `maocode.profile` may not be committed in a project, as `UserProfiles.sharedProblem` reports it. */
type SharedProblem = NonNullable<ReturnType<typeof UserProfiles.sharedProblem>>

/** What `profiles.import` says about a profile it may not store in the project, by the setting it names. */
const sharedRefusalMessage = (problem: SharedProblem) => {
  switch (problem.kind) {
    case 'accounts':
      return 'a profile shared in the project cannot carry accounts'
    case 'secret':
      return `a profile shared in the project cannot carry a secret reference (${problem.path})`
    case 'model':
      return `a profile shared in the project cannot choose a model (${problem.path})`
    case 'machine-path':
      return `a profile shared in the project cannot name a machine path (${problem.path}: ${problem.value ?? ''})`
  }
}

/**
 * What `profiles.import` says next, for every kind: a committed profile holds settings only, and the home profile of the
 * same name lays a person's own accounts, secrets, models and paths over it.
 */
const sharedRefusalHint =
  'Import it into your home instead (--place home): a committed profile holds settings only, and a same-named home profile layers its accounts over it.'

/** `profiles.*` over the same store, registry and selection rules as `config.*` and the boot. */
export const makeProfileService = (options: ProfileServiceOptions) => {
  const store = options.store
  const registry = options.registry
  const projectOf = (input: { readonly project?: string | null | undefined }) => (input.project === undefined ? options.project : input.project)
  /** The project whose profiles may be read: an untrusted project's `.maocode/` never loads. */
  const loadedProject = (project: string | null) =>
    project === null ? Effect.succeed(null) : Effect.map(options.projectActive(project), active => (active ? project : null))

  const storeFailure = (error: { readonly _tag: string; readonly message: string; readonly hint: string }) =>
    new ConfigValueInvalid({ key: 'profile.default', message: error.message, hint: error.hint })

  const available = (project: string | null) => ConfigLayers.profileNames({ store, project })

  /**
   * One profile as boot reads it, through the same read the runtime uses. `candidate` answers for one place and name
   * instead of the store: a profile being previewed is resolved whole, with every parent it composes, before anything
   * is written.
   */
  const resolveNamed = (
    name: string,
    project: string | null,
    candidate?: { readonly where: 'home' | 'project'; readonly name: string; readonly document: UserProfileFile; readonly file: string },
  ) =>
    UserProfiles.resolve({
      name,
      selectedBy: 'invocation',
      read: (where, each) => {
        if (candidate !== undefined && candidate.where === where && candidate.name === each)
          return Effect.succeed(Option.some({ document: candidate.document, file: candidate.file }))
        return ConfigLayers.readProfile({ store, where, project, name: each }).pipe(Effect.mapError(storeFailure))
      },
      available: available(project).pipe(Effect.mapError(storeFailure)),
      distributionFile: distributionProfile.file,
    }).pipe(
      // A composition problem reaches this channel whole: the hint names the file to change and what to write, and the
      // family stays small, so `mao profiles show` never answers with a raw Schema message.
      Effect.catchTags({
        UserProfileProblem: problem =>
          Effect.flatMap(available(project), names =>
            Effect.fail(new ProfileUnknown({ name, available: names, message: problem.message, hint: problem.hint })),
          ),
        ProfileMissing: problem => Effect.fail(new ProfileUnknown({ name, available: [...problem.available], message: problem.message, hint: problem.hint })),
        ProfileCycle: problem =>
          Effect.fail(new ProfileUnknown({ name, available: [...problem.path].filter(each => each !== name), message: problem.message, hint: problem.hint })),
        ProfileOverlayIncomplete: problem => Effect.fail(new ProfileRefused({ name, message: problem.message, hint: problem.hint })),
        ProfileVersionUnsupported: problem => Effect.fail(new ConfigValueInvalid({ key: `profile.${name}`, message: problem.message, hint: problem.hint })),
      }),
    )

  /** Rows for every setting `profile` changes against the defaults, or against `base`. */
  const diffRows = (profile: ProfileConfig, base: ProfileConfig | null) =>
    Effect.gen(function* () {
      const layersOf = (config: ProfileConfig | null, name: string) =>
        Effect.gen(function* () {
          const profileLayer: ProfileLayer | null =
            config === null ? null : { document: yield* toJson(config), location: name, active: true, name, suggested: false }
          const layers: Layers = { installation: emptyLayer('defaults'), profile: profileLayer, project: null, thread: null, env: () => undefined }
          return layers
        })
      const mine = yield* layersOf(profile, 'profile')
      const theirs = yield* layersOf(base, 'base')
      return registry.settings.flatMap((definition): ReadonlyArray<ProfileDiffRow> => {
        const own = resolveSetting(definition, mine)
        const other = resolveSetting(definition, theirs)
        if (own.source !== 'profile' && other.source !== 'profile') return []
        if (ConfigDocument.sameJson(own.value, other.value)) return []
        return [{ key: own.key, plugin: own.plugin, value: own.value, default: own.default, base: other.value, baseSource: other.source }]
      })
    })

  const switches = (config: ProfileConfig) => {
    const entries = Object.entries(config.plugins?.builtin ?? {})
    return {
      enables: entries.filter(([, each]) => each.enabled === true).map(([id]) => id),
      disables: entries.filter(([, each]) => each.enabled === false).map(([id]) => id),
    }
  }

  const sourceOf = (resolved: ResolvedProfile): ProfileSource => (resolved.active.source === 'missing' ? 'builtin' : resolved.active.source)

  const active = (project: string | null) =>
    Effect.gen(function* () {
      const loaded = yield* loadedProject(project)
      const installation = Option.getOrElse(yield* store.read({ scope: 'installation' }), (): JsonObject => ({}))
      const projectDocument = loaded === null ? {} : Option.getOrElse(yield* store.read({ scope: 'project', project: loaded }), (): JsonObject => ({}))
      const read = yield* ConfigAccess.readProfileLayer({
        store,
        installation,
        project: loaded === null ? null : { path: loaded, document: projectDocument, active: true },
        requested: options.env('MAOCODE_PROFILE'),
        safe: (options.env('MAOCODE_SAFE') ?? '') !== '',
      })
      return { installation, active: read.resolved?.active ?? null }
    })

  const list = Effect.fn('profiles list')(function* (input: { readonly project?: string | null | undefined }) {
    const project = yield* loadedProject(projectOf(input))
    const current = yield* active(projectOf(input))
    const homeNames = new Set(yield* store.listProfiles({ project: null }))
    const names = yield* available(project)
    const rows = yield* Effect.forEach(names, name =>
      Effect.gen(function* () {
        const resolved = yield* Effect.option(resolveNamed(name, project))
        const projectCopy = project !== null && (yield* store.listProfiles({ project })).includes(name)
        if (Option.isNone(resolved)) {
          const broken: ProfileRow = {
            id: name,
            name,
            description: `cannot be read: \`mao profiles get ${name}\` shows why`,
            source: homeNames.has(name) ? 'home' : 'project',
            file: null,
            extends: null,
            composition: null,
            enables: [],
            disables: [],
            approvals: null,
            active: current.active?.name === name,
            shadowed: false,
          }
          return broken
        }
        const each = resolved.value
        const stacked = homeNames.has(name) && projectCopy
        const row: ProfileRow = {
          id: name,
          name,
          description: each.document.description ?? '',
          source: sourceOf(each),
          file: each.active.file,
          extends: each.document.extends ?? null,
          composition: UserProfiles.describeComposition(each.document),
          ...switches(each.config),
          approvals: each.config.approvals?.mode ?? null,
          active: current.active?.name === name,
          shadowed: false,
        }
        if (!stacked) return [row]
        // The home profile lays over the committed copy instead of hiding it: show the base row with its own settings.
        const base = Option.flatten(yield* ConfigLayers.readProfile({ store, where: 'project', project, name }).pipe(Effect.option))
        const baseDocument = Option.getOrUndefined(base)
        return [
          row,
          baseDocument === undefined
            ? { ...row, source: 'project' as const, file: store.location({ scope: 'profile', name, project }), shadowed: true }
            : {
                id: name,
                name,
                description: baseDocument.document.description ?? '',
                source: 'project' as const,
                file: baseDocument.file,
                extends: baseDocument.document.extends ?? null,
                composition: UserProfiles.describeComposition(baseDocument.document),
                ...switches(baseDocument.document.config ?? {}),
                approvals: baseDocument.document.config?.approvals?.mode ?? null,
                active: current.active?.name === name,
                shadowed: true,
              },
        ]
      }),
    )
    const chosenForProject = projectOf(input) === null ? undefined : ConfigDocument.getAt(current.installation, ['profile', 'projects', projectOf(input) ?? ''])
    const result: ProfileList = {
      active: current.active,
      // The bottom of the stack, and not a choice: the default profile the build ships, under the installation, every
      // profile and the project.
      base: {
        name: distributionProfile.document.name,
        file: distributionProfile.file,
        description: distributionProfile.document.description ?? '',
      },
      chosen: ConfigDocument.getAt(current.installation, ['profile', 'default']) !== undefined || chosenForProject !== undefined,
      profiles: rows.flat(),
    }
    return result
  })

  const get = Effect.fn('profiles get')(function* (input: { readonly name: string; readonly project?: string | null | undefined }) {
    const project = yield* loadedProject(projectOf(input))
    const resolved = yield* resolveNamed(input.name, project)
    const detail: ProfileDetail = {
      name: input.name,
      source: sourceOf(resolved),
      file: resolved.active.file,
      layers: resolved.layers,
      chain: resolved.active.chain,
      contributions: resolved.contributions.map(each => ({
        profile: each.profile,
        source: each.source,
        file: each.file,
        parts: [...each.parts],
        via: each.via,
        order: each.order,
      })),
      document: resolved.document,
      effective: resolved.config,
      diff: yield* diffRows(resolved.config, null),
    }
    return detail
  })

  const diff = Effect.fn('profiles diff')(function* (input: {
    readonly name: string
    readonly against?: string | undefined
    readonly project?: string | null | undefined
  }) {
    const project = yield* loadedProject(projectOf(input))
    const resolved = yield* resolveNamed(input.name, project)
    const base = input.against === undefined ? null : (yield* resolveNamed(input.against, project)).config
    const rows = yield* diffRows(resolved.config, base)
    return { name: input.name, against: input.against ?? null, rows, count: rows.length }
  })

  const placeOf = (place: ProfilePlace | undefined, project: string | null) =>
    Effect.gen(function* () {
      const chosen = place ?? (project === null ? 'home' : 'project')
      if (chosen === 'project' && project === null)
        return yield* new ProfileRefused({
          name: '',
          message: 'storing a profile in the project needs a trusted project',
          hint: 'Run it inside the project after `mao trust`, or pass --place home to keep it in your home.',
        })
      return chosen
    })

  const targetOf = (name: string, place: ProfilePlace, project: string | null): ConfigTarget => ({
    scope: 'profile',
    name,
    project: place === 'project' ? project : null,
  })

  const refuseReserved = (name: string) =>
    UserProfiles.reserved.includes(name)
      ? Effect.fail(
          new ProfileRefused({
            name,
            message: `${name} is a built-in profile`,
            hint: `Pick another name; \`--extends ${name}\` starts from it.`,
          }),
        )
      : Effect.void

  /** Validates a profile's settings as boot will: the profile Schema, known built-in ids, each built-in's own config Schema. */
  const validateConfig = (config: ProfileConfig) => Effect.flatMap(toJson(config), document => validateDocument({ registry, scope: 'profile', document }))

  const packPlugins = (names: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      if (names.length === 0) return { builtin: {}, outside: [] }
      const listed = Option.getOrElse(Schema.decodeUnknownOption(PackRows)(yield* options.packs), () => [])
      const builtin: Record<string, { enabled: true; config?: Schema.Json }> = {}
      const outside: Array<string> = []
      for (const name of names) {
        const pack = listed.find(each => each.name === name)
        if (pack === undefined)
          return yield* new ProfileUnknown({
            name,
            available: listed.map(each => each.name),
            message: `no pack is named ${name}`,
            hint:
              listed.length === 0
                ? 'The plugin manager is not loaded here; enable it, or list plugins with --enable instead.'
                : `Use one of ${listed.map(each => each.name).join(', ')}.`,
          })
        for (const plugin of pack.plugins) {
          if (registry.builtins.some(entry => entry.id === plugin.id))
            builtin[plugin.id] = plugin.config === undefined ? { enabled: true } : { enabled: true, config: plugin.config }
          else outside.push(plugin.id)
        }
      }
      return { builtin, outside }
    })

  const knownIds = (ids: ReadonlyArray<string>) =>
    Effect.forEach(ids, id =>
      registry.builtins.some(entry => entry.id === id)
        ? Effect.succeed(id)
        : Effect.fail(
            new ConfigValueInvalid({
              key: `${id}.enabled`,
              message: `no built-in plugin is named ${id}`,
              hint: `Use one of ${registry.builtins.map(entry => entry.id).join(', ')}.`,
            }),
          ),
    )

  const create = Effect.fn('profiles create')(function* (input: {
    readonly name: string
    readonly description?: string | undefined
    readonly place?: ProfilePlace | undefined
    readonly extends?: string | undefined
    readonly use?: ReadonlyArray<string> | undefined
    readonly fromCurrent?: boolean | undefined
    readonly enable?: ReadonlyArray<string> | undefined
    readonly disable?: ReadonlyArray<string> | undefined
    readonly packs?: ReadonlyArray<string> | undefined
    readonly approvals?: 'ask' | 'auto-edit' | 'full-access' | undefined
    readonly layout?: string | undefined
    readonly theme?: string | undefined
    readonly overwrite?: boolean | undefined
    readonly project?: string | null | undefined
  }) {
    yield* refuseReserved(input.name)
    if (input.extends !== undefined && input.use !== undefined)
      return yield* new ProfileRefused({
        name: input.name,
        message: 'pass --extends for one parent, or --use for a composition, not both',
        hint: `Use \`--use ${input.extends}\` for the same result: --extends is the one-profile spelling of --use.`,
      })
    const project = yield* loadedProject(projectOf(input))
    const place = yield* placeOf(input.place, project)
    const target = targetOf(input.name, place, project)
    const existing = yield* store.read(target)
    if (Option.isSome(existing) && input.overwrite !== true)
      return yield* new ProfileRefused({
        name: input.name,
        message: `a profile named ${input.name} already exists at ${store.location(target)}`,
        hint: 'Pass --overwrite to replace it, or pick another name.',
      })
    if (input.extends !== undefined) yield* resolveNamed(input.extends, project)
    // Every entry, and every part it names, is checked before the document is written: a typo, a loop or a part the
    // parent never sets fails here, so a refused `create` leaves no half-made profile behind.
    for (const entry of input.use ?? []) {
      const parent = yield* resolveNamed(UserProfiles.parseExtendsEntry(entry).name, project)
      yield* UserProfiles.partsFor({ profile: input.name, entry, document: parent.document })
    }
    if (input.approvals !== undefined) yield* ConfigAccess.ensureHuman('approvals.mode', 'profile')
    const builtin: Record<string, { enabled?: boolean; config?: Schema.Json }> = {}
    let mode = input.approvals
    if (input.fromCurrent === true) {
      const layers = yield* options.config.readLayers({ project })
      for (const document of [layers.installation.document, layers.project?.active === true ? layers.project.document : {}]) {
        const entries = ConfigDocument.getAt(document, ['plugins', 'builtin'])
        const decoded = Option.getOrElse(
          Schema.decodeUnknownOption(
            Schema.Record(Schema.String, Schema.Struct({ enabled: Schema.optionalKey(Schema.Boolean), config: Schema.optionalKey(Schema.Json) })),
          )(entries ?? {}),
          () => ({}),
        )
        for (const [id, settings] of Object.entries(decoded)) builtin[id] = { ...builtin[id], ...settings }
      }
      const current = registry.byKey.get('approvals.mode')
      const currentMode = current === undefined ? undefined : resolveSetting(current, { ...layers, profile: null, thread: null }).value
      if (mode === undefined && (currentMode === 'auto-edit' || currentMode === 'full-access')) mode = currentMode
    }
    const packed = yield* packPlugins(input.packs ?? [])
    Object.assign(builtin, packed.builtin)
    for (const id of yield* knownIds(input.enable ?? [])) builtin[id] = { ...builtin[id], enabled: true }
    for (const id of yield* knownIds(input.disable ?? [])) builtin[id] = { ...builtin[id], enabled: false }
    const config: ProfileConfig = {
      ...(Object.keys(builtin).length === 0 ? {} : { plugins: { builtin } }),
      ...(mode === undefined ? {} : { approvals: { mode } }),
    }
    yield* validateConfig(config)
    // The composition is a field like any other: added only when one was asked for, since `use: []` would read as a
    // composition of nothing at all.
    const use = input.use === undefined || input.use.length === 0 ? undefined : [...input.use]
    const withoutUse: UserProfileFile = {
      format: 'maocode.profile',
      version: 1,
      name: input.name,
      ...(input.description === undefined ? {} : { description: input.description }),
      ...(input.extends === undefined ? {} : { extends: input.extends }),
      ...(Object.keys(config).length === 0 ? {} : { config }),
      ...(input.packs === undefined || input.packs.length === 0 ? {} : { packs: input.packs }),
      ...(input.layout === undefined ? {} : { layout: input.layout }),
      ...(input.theme === undefined ? {} : { theme: input.theme }),
      ...(packed.outside.length === 0 ? {} : { notes: [`Not built in, install with \`mao packs install\`: ${packed.outside.join(', ')}`] }),
    }
    const document: UserProfileFile = use === undefined ? withoutUse : { ...withoutUse, use }
    yield* store.write(target, yield* toJson(document))
    const resolved = yield* resolveNamed(input.name, project)
    const result: ProfileWritten = {
      name: input.name,
      place,
      file: store.location(target),
      document,
      replaced: Option.isSome(existing),
      diff: yield* diffRows(resolved.config, null),
      hint: `Try it once with \`mao --profile ${input.name} …\`; make it your default with \`mao profiles use ${input.name}\`.${place === 'project' ? ' Commit the file so collaborators see it.' : ''}`,
    }
    return result
  })

  /** The installation document with `profile.default` (or this project's entry) set to `name`, or removed. */
  const choose = (installation: JsonObject, path: ReadonlyArray<string>, name: string | null) =>
    name === null ? ConfigDocument.unsetAt(installation, path) : ConfigDocument.setAt(installation, path, name)

  const writeInstallation = (document: JsonObject) =>
    Effect.gen(function* () {
      yield* validateDocument({ registry, scope: 'installation', document })
      yield* store.write({ scope: 'installation' }, document)
      return yield* options.config.applyLive
    })

  const use = Effect.fn('profiles use')(function* (input: {
    readonly name?: string | undefined
    readonly thisProject?: boolean | undefined
    readonly clear?: boolean | undefined
    readonly project?: string | null | undefined
  }) {
    const projectPath = projectOf(input)
    const project = yield* loadedProject(projectPath)
    if (input.clear !== true && input.name === undefined)
      return yield* new ProfileRefused({ name: '', message: 'name a profile, or pass --clear', hint: '`mao profiles list` shows them.' })
    if (input.thisProject === true && projectPath === null)
      return yield* new ProfileRefused({
        name: input.name ?? '',
        message: '--this-project needs a project',
        hint: 'Run it inside the project, or pass --project <dir>.',
      })
    const name = input.clear === true ? null : (input.name ?? null)
    if (name !== null) {
      const resolved = yield* resolveNamed(name, project)
      // Switching to a profile that carries an approval mode changes what agents may do: a person decides.
      if (resolved.config.approvals?.mode !== undefined) yield* ConfigAccess.ensureHuman('approvals.mode', 'profile', true)
    }
    const path = input.thisProject === true ? ['profile', 'projects', projectPath ?? ''] : ['profile', 'default']
    const installation = Option.getOrElse(yield* store.read({ scope: 'installation' }), (): JsonObject => ({}))
    const previous = ConfigDocument.getAt(installation, path)
    const next = choose(installation, path, name)
    const live = ConfigDocument.sameJson(installation, next) ? null : yield* writeInstallation(next)
    yield* options.config.publish({ key: input.thisProject === true ? 'profile.projects' : 'profile.default', scope: 'installation', value: name })
    const after = yield* active(projectPath)
    const overridden = options.env('MAOCODE_PROFILE')
    return {
      name,
      previous: typeof previous === 'string' ? previous : null,
      key: input.thisProject === true ? 'profile.projects' : 'profile.default',
      active: after.active,
      live,
      hint:
        overridden !== undefined && overridden !== ''
          ? `MAOCODE_PROFILE=${overridden} still wins in this process; unset it to use ${name ?? 'the defaults'}.`
          : name === null
            ? 'Back to the defaults (minimal).'
            : `${name} applies from now on${input.thisProject === true ? ' in this project' : ''}; \`mao profiles use --clear\` returns to the defaults.`,
    }
  })

  const references = (document: UserProfileFile) => [
    ...(document.accounts ?? []).map(account => `${account.provider}:${account.name}`),
    ...SecretReferences.aliases([JSON.stringify(document)]).map(alias => `secret:${alias}`),
  ]

  const exportProfile = Effect.fn('profiles export')(function* (input: {
    readonly name: string
    readonly resolved?: boolean | undefined
    readonly project?: string | null | undefined
  }) {
    const project = yield* loadedProject(projectOf(input))
    const resolved = yield* resolveNamed(input.name, project)
    const own = resolved.document
    const flattened: UserProfileFile = {
      format: own.format,
      version: own.version,
      name: own.name,
      ...(own.description === undefined ? {} : { description: own.description }),
      ...(Object.keys(resolved.config).length === 0 ? {} : { config: resolved.config }),
      ...(own.packs === undefined ? {} : { packs: own.packs }),
      ...(own.layout === undefined ? {} : { layout: own.layout }),
      ...(own.theme === undefined ? {} : { theme: own.theme }),
      ...(own.accounts === undefined ? {} : { accounts: own.accounts }),
      ...(own.notes === undefined ? {} : { notes: own.notes }),
    }
    const document = input.resolved === true ? flattened : own
    const result: ProfileExport = { document, share: yield* ConfigShare.pack(sharePrefix, document), references: references(document) }
    return result
  })

  const importInvalid = (message: string) =>
    new ConfigImportInvalid({
      message,
      hint: 'Pass the JSON `mao profiles export` printed (a maocode.profile document), or its whole maoprofile1. share string.',
    })

  const importProfile = Effect.fn('profiles import')(function* (input: {
    readonly document?: Schema.Json | undefined
    readonly share?: string | undefined
    readonly name?: string | undefined
    readonly place?: ProfilePlace | undefined
    readonly apply?: boolean | undefined
    readonly confirm?: boolean | undefined
    readonly project?: string | null | undefined
  }) {
    if ((input.document === undefined) === (input.share === undefined)) return yield* importInvalid('profiles.import takes exactly one of document or share')
    const raw =
      input.share !== undefined
        ? yield* ConfigShare.unpack(sharePrefix, input.share).pipe(Effect.mapError(error => importInvalid(error.message)))
        : input.document
    const decoded = yield* decodeProfile(raw, decodeOptions).pipe(Effect.mapError(error => importInvalid(`not a maocode.profile document: ${error.message}`)))
    if (input.apply === true && input.confirm !== true)
      return yield* new ConfigConfirmationRequired({
        message: 'saving an imported profile writes a file and needs confirm: true',
        hint: 'Preview it first without apply, then re-run with apply: true and confirm: true (`mao profiles import <share> --apply --confirm`).',
      })
    const name = input.name ?? decoded.name
    yield* refuseReserved(name)
    const known = new Set(registry.builtins.map(entry => entry.id))
    const builtin = decoded.config?.plugins?.builtin ?? {}
    const unknownBuiltins = Object.keys(builtin).filter(id => !known.has(id))
    // Ids this installation does not ship are skipped at boot; validate the rest as boot would.
    const checked: ProfileConfig = {
      ...decoded.config,
      ...(decoded.config?.plugins === undefined
        ? {}
        : { plugins: { ...decoded.config.plugins, builtin: Object.fromEntries(Object.entries(builtin).filter(([id]) => known.has(id))) } }),
    }
    yield* validateConfig(checked)
    const project = yield* loadedProject(projectOf(input))
    const place = yield* placeOf(input.place, project)
    // A committed profile is shared: it never carries one person's accounts, secrets, models or machine paths.
    const shared = place === 'project' ? UserProfiles.sharedProblem({ document: decoded, project }) : undefined
    if (shared !== undefined) return yield* new ProfileRefused({ name, message: sharedRefusalMessage(shared), hint: sharedRefusalHint })
    const target = targetOf(name, place, project)
    const replaces = Option.isSome(yield* store.read(target))
    const document: UserProfileFile = { ...decoded, name }
    if (document.extends !== undefined && document.use !== undefined)
      return yield* new ProfileRefused({
        name,
        message: `${name} sets both extends and use`,
        hint: `Keep \`extends\` for one parent, or \`use\` for several: \`"use": ["${document.extends}"]\` reads the same.`,
      })
    // The preview resolves the document as boot will, with the parents it composes in turn: a document that is not on
    // disk yet answers for itself, so a composed profile previews its real effect and a loop is named as one.
    const resolved = yield* resolveNamed(name, project, { where: place, name, document: { ...document, config: checked }, file: store.location(target) })
    const rows = yield* diffRows(resolved.config, null)
    if (input.apply === true) {
      if (decoded.config?.approvals?.mode !== undefined) yield* ConfigAccess.ensureHuman('approvals.mode', 'profile', true)
      yield* store.write(target, yield* toJson(document))
    }
    return {
      applied: input.apply === true,
      name,
      place,
      file: store.location(target),
      replaces,
      diff: rows,
      unknownBuiltins,
      hint:
        input.apply === true
          ? `Saved. Try it with \`mao --profile ${name} …\`, or \`mao profiles use ${name}\`.`
          : `Nothing was written. ${replaces ? `It replaces the ${name} profile at ${store.location(target)}. ` : ''}Re-run with apply and confirm (\`mao profiles import <share> --apply --confirm\`).`,
    }
  })

  const remove = Effect.fn('profiles remove')(function* (input: {
    readonly name: string
    readonly place?: ProfilePlace | undefined
    readonly project?: string | null | undefined
  }) {
    yield* refuseReserved(input.name)
    const projectPath = projectOf(input)
    const project = yield* loadedProject(projectPath)
    const inHome = (yield* store.listProfiles({ project: null })).includes(input.name)
    const inProject = project !== null && (yield* store.listProfiles({ project })).includes(input.name)
    const place = input.place ?? (inHome ? 'home' : inProject ? 'project' : undefined)
    if (place === undefined || (place === 'home' && !inHome) || (place === 'project' && !inProject))
      return yield* new ProfileUnknown({
        name: input.name,
        available: yield* available(project),
        message: `no stored profile is named ${input.name}${input.place === undefined ? '' : ` in the ${input.place}`}`,
        hint: '`mao profiles list` shows where each one lives.',
      })
    const target = targetOf(input.name, place, project)
    yield* store.remove(target)
    const installation = Option.getOrElse(yield* store.read({ scope: 'installation' }), (): JsonObject => ({}))
    const projects = ConfigDocument.getAt(installation, ['profile', 'projects'])
    const stale: Array<ReadonlyArray<string>> = [
      ...(ConfigDocument.getAt(installation, ['profile', 'default']) === input.name ? [['profile', 'default']] : []),
      ...(typeof projects === 'object' && projects !== null && !Array.isArray(projects)
        ? Object.entries(projects)
            .filter(([, value]) => value === input.name)
            .map(([path]) => ['profile', 'projects', path])
        : []),
    ]
    // A same-named copy elsewhere still answers the choice: keep it then.
    const stillThere = Option.isSome(yield* Effect.option(resolveNamed(input.name, project)))
    const cleared = stillThere ? [] : stale
    if (cleared.length > 0) yield* writeInstallation(cleared.reduce(ConfigDocument.unsetAt, installation))
    return {
      name: input.name,
      file: store.location(target),
      cleared: cleared.map(path => path.join('.')),
      hint: stillThere
        ? `Another ${input.name} profile still exists; \`mao profiles list\` shows it.`
        : cleared.length > 0
          ? 'Your default was this profile: back to the defaults (minimal).'
          : 'Removed.',
    }
  })

  return { list, get, diff, create, use, export: exportProfile, import: importProfile, remove }
}
