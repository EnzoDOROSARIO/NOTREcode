import { ApprovalModes, approvalModes, type ApprovalMode } from '@maocode/runtime-contracts/approvals'
import { Effect, Option, Schema } from 'effect'
import type { ActiveProfile, InstallationConfigFile, ProfileAccount, ProfileConfig, ProfileSelectedBy, ProjectConfigFile, UserProfileFile } from './config.ts'

/**
 * Named user profiles (`mao --profile alex`): a shareable set of config values and plugin switches layered between the
 * installation and the project (defaults → installation → profile → project → thread). A profile committed in a project
 * is the shared base; a same-named profile in the home lays the person's own settings (accounts included) over it, never
 * the other way around. Not the runtime's deployment profiles (`local`, `server`, `worker` in `profiles.ts`), which
 * decide how a process is built, not what a person turns on.
 *
 * Only types come from `config.ts`, so `config.ts` can call these without a module cycle.
 */

/** Why a requested profile could not be used, with what to do instead. */
export class UserProfileProblem extends Schema.TaggedError<UserProfileProblem>()('UserProfileProblem', {
  profile: Schema.String,
  message: Schema.String,
  hint: Schema.String,
}) {}

/** Built-in profiles every installation has; their names are reserved. */
const minimal: UserProfileFile = {
  format: 'maocode.profile',
  version: 1,
  name: 'minimal',
  description: 'The defaults: only what every installation runs (threads, runs, the inbox, MCP, goals, reviews…). Changes nothing.',
}

/**
 * Every first-party built-in that is safe to turn on for one person on one machine. Left out on purpose: plugins that
 * open the installation to others or the network (relay, members, discovery, pools, drafts), run foreign code
 * (external-hooks, dsh-compat), watch remote services on their own (pr-steward, watchtower), read other tools' files
 * (sessions), and the capability built-ins each `mao` command already turns on when it needs them (models, tools, agent-loop…).
 */
const fullBuiltins = ['tracing', 'budgets', 'backlog', 'task-collab', 'prompt-stash', 'policies', 'references', 'agent-plan'] as const

const full: UserProfileFile = {
  format: 'maocode.profile',
  version: 1,
  name: 'full',
  description:
    'Every first-party plugin that makes sense for one person: tracing, budgets, the backlog, task collaboration, prompts, policies, references and agent plans.',
  config: { plugins: { builtin: Object.fromEntries(fullBuiltins.map(id => [id, { enabled: true }])) } },
}

const builtinProfiles: ReadonlyArray<UserProfileFile> = [minimal, full]

/** Where a profile document was found: the distribution's default is a layer, never a lookup result. */
export interface ProfileDocument {
  readonly document: UserProfileFile
  readonly source: 'builtin' | 'home' | 'project'
  /** The file (or store key) it was read from; `null` for a built-in. */
  readonly file: string | null
}

/** One document that went into the effective settings: a same-named home profile lays over the project's copy. */
interface ProfileLayerRef {
  readonly source: 'builtin' | 'home' | 'project' | 'distribution'
  readonly file: string | null
}

/** The default profile a build ships (`distribution.json`), and where it lives: the base of every layering. */
export interface DistributionProfile {
  readonly document: UserProfileFile
  readonly file: string
}

/** A profile with its `extends` chain applied: what the boot overlays on the installation. */
export interface ResolvedProfile {
  readonly active: ActiveProfile
  readonly config: ProfileConfig
  /** The profile itself (not its parents): description, packs, layout, theme, accounts, notes. */
  readonly document: UserProfileFile
  /** Every document whose settings apply, base first: the distribution's default, then a same-named home over the project. */
  readonly layers: ReadonlyArray<ProfileLayerRef>
  /**
   * The accounts the profile declares, from every document in the chain (a nearer document wins on the same name). They
   * are references only: the accounts plugin reconciles them into the store on first use (adopting a detected official
   * CLI login, or creating the account's own profile directory), never reading a token.
   */
  readonly accounts: ReadonlyArray<ProfileAccount>
}

/**
 * Which profile applies, strongest first: `--profile` (or `MAOCODE_PROFILE`), the installation's choice for this
 * project, the installation default, then the project's suggestion (`.maocode/config.json` `profile.default`). A
 * person's own choice always beats what a repository suggests.
 */
const select = (options: {
  readonly requested: string | undefined
  readonly installation: InstallationConfigFile
  readonly project: string | null
  readonly projectFile: ProjectConfigFile
}): { readonly name: string; readonly selectedBy: ProfileSelectedBy } | null => {
  if (options.requested !== undefined && options.requested !== '') return { name: options.requested, selectedBy: 'invocation' }
  const forProject = options.project === null ? undefined : options.installation.profile?.projects?.[options.project]
  if (forProject !== undefined) return { name: forProject, selectedBy: 'installation-project' }
  const fallback = options.installation.profile?.default
  if (fallback !== undefined) return { name: fallback, selectedBy: 'installation' }
  const suggested = options.projectFile.profile?.default
  if (suggested !== undefined) return { name: suggested, selectedBy: 'project' }
  return null
}

/**
 * `child` over `parent`, by the rules a project applies over an installation: a plugin's `enabled` wins and its `config`
 * replaces the parent's whole, directories add up, `load` and `approvals.mode` are replaced (both come from the same person).
 */
const layer = (parent: ProfileConfig, child: ProfileConfig): ProfileConfig => {
  const builtin = { ...parent.plugins?.builtin }
  for (const [id, settings] of Object.entries(child.plugins?.builtin ?? {})) builtin[id] = { ...builtin[id], ...settings }
  const installed = { ...parent.plugins?.installed }
  for (const [id, settings] of Object.entries(child.plugins?.installed ?? {})) installed[id] = { ...installed[id], ...settings }
  const directories = [...(parent.plugins?.directories ?? []), ...(child.plugins?.directories ?? [])]
  const load = child.plugins?.load ?? parent.plugins?.load
  const mode = child.approvals?.mode ?? parent.approvals?.mode
  const plugins = {
    ...(Object.keys(builtin).length === 0 ? {} : { builtin }),
    ...(Object.keys(installed).length === 0 ? {} : { installed }),
    ...(directories.length === 0 ? {} : { directories }),
    ...(load === undefined ? {} : { load }),
  }
  return {
    ...(Object.keys(plugins).length === 0 ? {} : { plugins }),
    ...(mode === undefined ? {} : { approvals: { mode } }),
  }
}

const maxDepth = 8

/**
 * Finds `name` (the home first, so a repository cannot shadow a person's own profile, then the project, then the
 * built-ins) and applies its `extends` chain. A home profile and a project profile of the same name stack: the
 * committed settings apply first, the personal ones over them, so collaborators share the base and each keeps their
 * accounts, theme and overrides at home. A name nobody has fails when this invocation asked for it (`--profile`,
 * `MAOCODE_PROFILE`); a stale default only reports `source: 'missing'`, so one deleted file never stops every boot.
 */
const resolve = <E, R>(options: {
  readonly name: string
  readonly selectedBy: ProfileSelectedBy
  /** Reads `<home>/profiles/<name>.json` (`home`) or `<project>/.maocode/profiles/<name>.json` (`project`; none when the project does not load). */
  readonly read: (where: 'home' | 'project', name: string) => Effect.Effect<Option.Option<{ readonly document: UserProfileFile; readonly file: string }>, E, R>
  /** Names available, for the hint. */
  readonly available: Effect.Effect<ReadonlyArray<string>, E, R>
  /**
   * Default true. False for a load that cannot see the project's profiles (the runtime's installation-only pass): a name
   * it does not find is reported `missing` instead of failing, since the full load decides.
   */
  readonly strict?: boolean
  /**
   * The default profile the build ships (`packages/runtime/distribution.json`), named in `layers`: it is the base of
   * every resolution, beneath the installation, the user profiles and the project, and nobody selects it.
   */
  readonly distributionFile: string
}) =>
  Effect.gen(function* () {
    const find = (name: string) =>
      Effect.gen(function* () {
        const home = yield* options.read('home', name)
        if (Option.isSome(home)) return Option.some<ProfileDocument>({ ...home.value, source: 'home' })
        const project = yield* options.read('project', name)
        if (Option.isSome(project)) return Option.some<ProfileDocument>({ ...project.value, source: 'project' })
        const builtin = builtinProfiles.find(profile => profile.name === name)
        return builtin === undefined ? Option.none<ProfileDocument>() : Option.some<ProfileDocument>({ document: builtin, source: 'builtin', file: null })
      })
    /** The document and its `extends` parents, nearest first; `forbidden` names close an implicit same-name loop. */
    const parentsOf = (top: ProfileDocument, forbidden: ReadonlySet<string>) =>
      Effect.gen(function* () {
        const chain: Array<ProfileDocument> = [top]
        let parentName = top.document.extends
        while (parentName !== undefined) {
          const seen = chain.map(each => each.document.name)
          if (seen.includes(parentName) || forbidden.has(parentName) || chain.length >= maxDepth)
            return yield* new UserProfileProblem({
              profile: options.name,
              message: `profile ${options.name} extends a cycle or a chain deeper than ${maxDepth}: ${[...seen, parentName].join(' → ')}`,
              hint: `Remove the \`extends\` that closes the loop in ${chain.at(-1)?.file ?? parentName}.`,
            })
          const parent = yield* find(parentName)
          if (Option.isNone(parent))
            return yield* new UserProfileProblem({
              profile: options.name,
              message: `profile ${chain.at(-1)?.document.name ?? options.name} extends ${parentName}, which does not exist`,
              hint: `Create ${parentName}, or extend one of ${(yield* options.available).join(', ')}.`,
            })
          chain.push(parent.value)
          parentName = parent.value.document.extends
        }
        return chain
      })
    const home = yield* options.read('home', options.name)
    const project = yield* options.read('project', options.name)
    const top = Option.isSome(home)
      ? Option.some<ProfileDocument>({ ...home.value, source: 'home' })
      : Option.isSome(project)
        ? Option.some<ProfileDocument>({ ...project.value, source: 'project' })
        : Option.map(Option.fromNullishOr(builtinProfiles.find(profile => profile.name === options.name)), (document): ProfileDocument => ({
            document,
            source: 'builtin',
            file: null,
          }))
    if (Option.isNone(top)) {
      const names = yield* options.available
      if (options.selectedBy === 'invocation' && options.strict !== false)
        return yield* new UserProfileProblem({
          profile: options.name,
          message: `no profile is named ${options.name}`,
          hint: `Use one of ${names.join(', ')} (\`mao profiles list\`), or create it: \`mao profiles create ${options.name}\`.`,
        })
      const missing: ResolvedProfile = {
        active: { name: options.name, selectedBy: options.selectedBy, source: 'missing', file: null, chain: [], builtinIds: [] },
        config: {},
        document: { format: 'maocode.profile', version: 1, name: options.name },
        // No profile was layered; the distribution's defaults still are, which is what a boot with a stale default runs.
        layers: [{ source: 'distribution', file: options.distributionFile }],
        accounts: [],
      }
      return missing
    }
    const topDocs = yield* parentsOf(top.value, new Set())
    const base: Option.Option<ProfileDocument> =
      Option.isSome(home) && Option.isSome(project) ? Option.some<ProfileDocument>({ ...project.value, source: 'project' }) : Option.none()
    // The committed copy is the base the personal one extends, so its settings apply first and stay where home is silent.
    const baseDocs = Option.isNone(base) ? [] : yield* parentsOf(base.value, new Set([options.name]))
    const documents = [...baseDocs.toReversed(), ...topDocs.toReversed()].filter(
      (document, index, all) => all.findIndex(other => other.source === document.source && other.document.name === document.document.name) === index,
    )
    const config = documents.reduce<ProfileConfig>((acc, each) => layer(acc, each.document.config ?? {}), {})
    const chain = [
      ...(Option.isNone(base) ? [] : [base.value.document.name, ...baseDocs.slice(1).map(each => each.document.name)]),
      ...topDocs.slice(1).map(each => each.document.name),
    ].filter((name, index, all) => all.indexOf(name) === index)
    const resolved: ResolvedProfile = {
      active: {
        name: options.name,
        selectedBy: options.selectedBy,
        source: top.value.source,
        file: top.value.file,
        chain,
        builtinIds: Object.keys(config.plugins?.builtin ?? {}),
      },
      config,
      document: top.value.document,
      layers: [{ source: 'distribution', file: options.distributionFile }, ...documents.map(each => ({ source: each.source, file: each.file }))],
      accounts: declaredIn(documents),
    }
    return resolved
  })

/** Declared accounts over the chain: a later document (the person's home profile) replaces one it names again. */
const declaredIn = (documents: ReadonlyArray<ProfileDocument>): ReadonlyArray<ProfileAccount> => {
  const byName = new Map<string, ProfileAccount>()
  for (const document of documents) for (const account of document.document.accounts ?? []) byName.set(account.name, account)
  return [...byName.values()]
}

const rank = (mode: ApprovalMode) => (ApprovalModes.isFullAccess(mode) ? approvalModes.indexOf('full-auto') : approvalModes.indexOf(mode))

/**
 * The installation document with the distribution's default profile and the selected profile laid over it, so
 * `mergeConfig` then applies the project as usual: distribution defaults, installation, user profile, project. The
 * approval mode a person chose a profile for (flag, environment, installation) replaces the installation's; one a
 * repository suggested may only tighten it, like any project setting.
 */
const overlay = (options: {
  readonly installation: InstallationConfigFile
  /** The default profile this build ships: beneath the installation, and beneath whatever profile is selected. */
  readonly distribution: DistributionProfile
  readonly profile: ResolvedProfile | null
}): InstallationConfigFile => {
  const installation = options.installation
  const distribution = options.distribution.document.config ?? {}
  // A distribution names its built-in set as the keys of `plugins.builtin`, the only ordered list the profile format
  // spells; an entry that sets no field therefore means "shipped, default unchanged". Those keys are the registry's
  // catalog and boot order (`builtins.ts`), not an installation setting: layering them would hand every boot 67 config
  // ids to validate, including ones the entry point at hand ships no code for.
  const listed = distribution.plugins?.builtin ?? {}
  const switched = Object.fromEntries(Object.entries(listed).filter(([, settings]) => Object.keys(settings).length > 0))
  const defaults = distribution.plugins === undefined ? distribution : { ...distribution, plugins: { ...distribution.plugins, builtin: switched } }
  const merged = layer(layer(defaults, { plugins: installation.plugins ?? {} }), options.profile?.config ?? {})
  const installationMode = installation.approvals?.mode ?? defaults.approvals?.mode
  const profileMode = options.profile?.config.approvals?.mode
  const suggested = options.profile?.active.selectedBy === 'project'
  const mode = profileMode === undefined || (suggested && rank(profileMode) >= rank(installationMode ?? 'ask')) ? installationMode : profileMode
  const plugins = merged.plugins === undefined ? installation.plugins : { ...installation.plugins, ...merged.plugins }
  return {
    ...installation,
    ...(plugins === undefined ? {} : { plugins }),
    ...(mode === undefined ? {} : { approvals: { mode } }),
  }
}

/** Selection, lookup with `extends`, and the overlay on the installation document; plus the built-in profiles. */
export class UserProfiles {
  static readonly builtin = builtinProfiles
  static readonly reserved: ReadonlyArray<string> = builtinProfiles.map(profile => profile.name)
  static readonly select = select
  static readonly resolve = resolve
  static readonly overlay = overlay
  static readonly layer = layer
}
