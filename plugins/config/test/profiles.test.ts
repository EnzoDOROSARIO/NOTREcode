import { NodeServices } from '@effect/platform-node'
import { assert, describe, it } from '@effect/vitest'
import { Kernel, withInvocation } from '@maocode/kernel'
import { builtinPlugins, ConfigLayers, local, runtimeInfo, UserProfileFile, UserProfiles } from '@maocode/runtime'
import { ConfigProvider, Effect, FileSystem, Layer, Path, Schema, type Scope } from 'effect'
import { withConfigBuiltin } from '../src/builtin.ts'
import { ConfigStores, makeConfigService, SettingsCatalog } from '../src/index.ts'
import { makeProfileService } from '../src/profiles.ts'

const builtins = withConfigBuiltin(builtinPlugins)
const registry = SettingsCatalog.make({ builtins })

const profile = (name: string, rest: Omit<UserProfileFile, 'format' | 'version' | 'name'> = {}): UserProfileFile => ({
  format: 'maocode.profile',
  version: 1,
  name,
  ...rest,
})

interface Fixture {
  readonly installation?: object
  readonly project?: object
  readonly trusted?: boolean
  readonly env?: Readonly<Record<string, string>>
  readonly homeProfiles?: ReadonlyArray<UserProfileFile>
  readonly projectProfiles?: ReadonlyArray<UserProfileFile>
}

/** A home and a project on disk with their config files and profiles, and the config and profile services over them. */
const setup = (fixture: Fixture = {}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-profiles-' })
    const home = path.join(root, 'home')
    const project = path.join(root, 'project')
    yield* fs.makeDirectory(path.join(home, 'profiles'), { recursive: true })
    yield* fs.makeDirectory(path.join(project, '.maocode', 'profiles'), { recursive: true })
    const json = (value: unknown) => JSON.stringify(value, null, 2)
    if (fixture.installation !== undefined) yield* fs.writeFileString(path.join(home, 'config.json'), json(fixture.installation))
    if (fixture.project !== undefined) yield* fs.writeFileString(path.join(project, '.maocode', 'config.json'), json(fixture.project))
    for (const each of fixture.homeProfiles ?? []) yield* fs.writeFileString(path.join(home, 'profiles', `${each.name}.json`), json(each))
    for (const each of fixture.projectProfiles ?? []) yield* fs.writeFileString(path.join(project, '.maocode', 'profiles', `${each.name}.json`), json(each))
    const store = yield* ConfigStores.file({ home, dataDir: path.join(home, 'data') })
    const options = {
      registry,
      store,
      project,
      projectActive: () => Effect.succeed(fixture.trusted ?? true),
      env: (name: string) => fixture.env?.[name],
    }
    const config = yield* makeConfigService({ ...options, secretExists: () => Effect.succeed(false), installedPlugins: Effect.succeed(null) })
    const profiles = makeProfileService({ ...options, config, packs: Effect.succeed(null) })
    /** The runtime's own boot merge for this home and project (what `local` loads). */
    const boot = (env: Readonly<Record<string, string>> = {}) =>
      ConfigLayers.load({ project, includeProject: fixture.trusted ?? true, store }).pipe(
        Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv({ env: { MAOCODE_HOME: home, ...fixture.env, ...env } })),
      )
    return { config, profiles, boot, home, project, store }
  })

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer)), timeout)

/** The recovery hint of a boot failure (a config read error carries none). */
const hintOf = (error: { readonly _tag: string }) => ('hint' in error && typeof error.hint === 'string' ? error.hint : '')

const sourceOf = (settings: ReadonlyArray<{ readonly key: string; readonly source: string; readonly value: Schema.Json }>, key: string) =>
  settings.find(each => each.key === key) ?? assert.fail(`no ${key}`)

describe('user profiles: layering', () => {
  it('selection: --profile / MAOCODE_PROFILE, then the installation for this project, its default, then the project suggestion', () => {
    const installation = { profile: { default: 'mine', projects: { '/repo': 'repo-only' } } }
    const projectFile = { profile: { default: 'suggested' } }
    assert.deepStrictEqual(UserProfiles.select({ requested: 'flag', installation, project: '/repo', projectFile }), { name: 'flag', selectedBy: 'invocation' })
    assert.deepStrictEqual(UserProfiles.select({ requested: undefined, installation, project: '/repo', projectFile }), {
      name: 'repo-only',
      selectedBy: 'installation-project',
    })
    assert.deepStrictEqual(UserProfiles.select({ requested: '', installation, project: '/other', projectFile }), { name: 'mine', selectedBy: 'installation' })
    assert.deepStrictEqual(UserProfiles.select({ requested: undefined, installation: {}, project: '/repo', projectFile }), {
      name: 'suggested',
      selectedBy: 'project',
    })
    assert.isNull(UserProfiles.select({ requested: undefined, installation: {}, project: null, projectFile: {} }))
  })

  live('defaults → installation → profile → project → thread, at boot and in config.get provenance', () =>
    Effect.gen(function* () {
      const fixture = yield* setup({
        installation: { profile: { default: 'alex' }, plugins: { builtin: { tracing: { enabled: true }, backlog: { enabled: false } } } },
        project: { plugins: { builtin: { budgets: { enabled: false } } } },
        projectProfiles: [
          profile('alex', {
            config: {
              plugins: { builtin: { backlog: { enabled: true }, budgets: { enabled: true }, 'prompt-stash': { enabled: true } } },
              approvals: { mode: 'full-access' },
            },
          }),
        ],
      })
      const booted = (yield* fixture.boot()).config
      assert.strictEqual(booted.profile?.name, 'alex')
      assert.strictEqual(booted.profile?.selectedBy, 'installation')
      // installation sets tracing; the profile flips backlog over the installation; the project turns budgets back off.
      assert.isTrue(booted.plugins.builtin['tracing']?.enabled)
      assert.isTrue(booted.plugins.builtin['backlog']?.enabled)
      assert.isFalse(booted.plugins.builtin['budgets']?.enabled)
      assert.strictEqual(booted.approvals.mode, 'full-access')

      const thread = 'thread-1'
      yield* fixture.config.set({ key: 'approvals.mode', value: 'ask', thread })
      const settings = (yield* fixture.config.get({ thread })).settings
      assert.strictEqual(sourceOf(settings, 'tracing.enabled').source, 'installation')
      assert.strictEqual(sourceOf(settings, 'backlog.enabled').source, 'profile')
      assert.strictEqual(sourceOf(settings, 'prompt-stash.enabled').source, 'profile')
      assert.deepInclude(sourceOf(settings, 'budgets.enabled'), { source: 'project', value: false })
      assert.deepInclude(sourceOf(settings, 'approvals.mode'), { source: 'thread', value: 'ask' })
      assert.strictEqual(sourceOf(settings, 'reviews.enabled').source, 'default')
      const elsewhere = (yield* fixture.config.get({ key: 'approvals.mode' })).settings
      assert.deepInclude(sourceOf(elsewhere, 'approvals.mode'), { source: 'profile', value: 'full-access' })
    }),
  )

  live('approvals: a chosen profile replaces the installation mode; a repository-suggested one may only tighten it', () =>
    Effect.gen(function* () {
      const loose = profile('loose', { config: { approvals: { mode: 'full-access' } } })
      const chosen = yield* setup({ installation: { approvals: { mode: 'ask' }, profile: { default: 'loose' } }, homeProfiles: [loose] })
      assert.strictEqual((yield* chosen.boot()).config.approvals.mode, 'full-access')
      const suggested = yield* setup({ installation: { approvals: { mode: 'ask' } }, project: { profile: { default: 'loose' } }, homeProfiles: [loose] })
      const config = (yield* suggested.boot()).config
      assert.strictEqual(config.profile?.selectedBy, 'project')
      assert.strictEqual(config.approvals.mode, 'ask')
      const get = (yield* suggested.config.get({ key: 'approvals.mode' })).settings
      assert.deepInclude(sourceOf(get, 'approvals.mode'), { value: 'ask' })
      // A project file may still tighten what a chosen profile loosened.
      const tightened = yield* setup({ installation: { profile: { default: 'loose' } }, project: { approvals: { mode: 'auto-edit' } }, homeProfiles: [loose] })
      assert.strictEqual((yield* tightened.boot()).config.approvals.mode, 'auto-edit')
    }),
  )
})

describe('user profiles: selection per invocation', () => {
  live('MAOCODE_PROFILE wins over the installation default; a name nobody has fails with the list, a stale default does not', () =>
    Effect.gen(function* () {
      const fixture = yield* setup({
        installation: { profile: { default: 'bob' } },
        projectProfiles: [profile('bob', { config: { plugins: { builtin: { backlog: { enabled: true } } } } })],
      })
      assert.strictEqual((yield* fixture.boot()).config.profile?.name, 'bob')
      const minimal = (yield* fixture.boot({ MAOCODE_PROFILE: 'minimal' })).config
      assert.deepInclude(minimal.profile, { name: 'minimal', selectedBy: 'invocation', source: 'builtin' })
      assert.isUndefined(minimal.plugins.builtin['backlog'])
      const full = (yield* fixture.boot({ MAOCODE_PROFILE: 'full' })).config
      assert.isTrue(full.plugins.builtin['tracing']?.enabled)
      const typo = yield* Effect.flip(fixture.boot({ MAOCODE_PROFILE: 'bobb' }))
      assert.include(typo.message, 'no profile is named bobb')
      assert.include(hintOf(typo), 'bob, full, minimal')
      const stale = yield* setup({ installation: { profile: { default: 'gone' } } })
      const config = (yield* stale.boot()).config
      assert.deepInclude(config.profile, { name: 'gone', source: 'missing' })
    }),
  )

  live('an untrusted project never lends its profiles, and says how to load them', () =>
    Effect.gen(function* () {
      const fixture = yield* setup({ trusted: false, projectProfiles: [profile('bob')] })
      const refused = yield* Effect.flip(fixture.boot({ MAOCODE_PROFILE: 'bob' }))
      assert.include(hintOf(refused), 'is not trusted')
      assert.include(hintOf(refused), '`mao trust`')
    }),
  )
})

describe('user profiles: collaborators', () => {
  live("one collaborator's profile never leaks into another's; a home copy hides the project one of the same name", () =>
    Effect.gen(function* () {
      const fixture = yield* setup({
        projectProfiles: [
          profile('alex', { config: { plugins: { builtin: { backlog: { enabled: true }, tracing: { enabled: true } } }, approvals: { mode: 'full-access' } } }),
          profile('bob', { config: { plugins: { builtin: { 'prompt-stash': { enabled: true } } } } }),
        ],
      })
      const bob = (yield* fixture.boot({ MAOCODE_PROFILE: 'bob' })).config
      assert.isTrue(bob.plugins.builtin['prompt-stash']?.enabled)
      assert.isUndefined(bob.plugins.builtin['backlog'])
      assert.isUndefined(bob.plugins.builtin['tracing'])
      assert.strictEqual(bob.approvals.mode, 'ask')
      const alex = (yield* fixture.boot({ MAOCODE_PROFILE: 'alex' })).config
      assert.isUndefined(alex.plugins.builtin['prompt-stash'])

      // Bob keeps a personal `bob` in his home: it wins, and the list shows the project copy as hidden.
      yield* fixture.profiles.create({ name: 'bob', place: 'home', enable: ['budgets'] })
      const personal = (yield* fixture.boot({ MAOCODE_PROFILE: 'bob' })).config
      assert.strictEqual(personal.profile?.source, 'home')
      assert.isTrue(personal.plugins.builtin['budgets']?.enabled)
      assert.isUndefined(personal.plugins.builtin['prompt-stash'])
      const listed = (yield* fixture.profiles.list({})).profiles.filter(row => row.name === 'bob')
      assert.deepStrictEqual(
        listed.map(row => [row.source, row.shadowed]),
        [
          ['home', false],
          ['project', true],
        ],
      )
    }),
  )

  live('extends applies the parent first; a cycle is refused with the loop named', () =>
    Effect.gen(function* () {
      const fixture = yield* setup({
        projectProfiles: [
          profile('team', { extends: 'full', config: { plugins: { builtin: { tracing: { enabled: false } } } } }),
          profile('alex', { extends: 'team', config: { plugins: { builtin: { backlog: { enabled: false } } } } }),
          profile('loop-a', { extends: 'loop-b' }),
          profile('loop-b', { extends: 'loop-a' }),
        ],
      })
      const detail = yield* fixture.profiles.get({ name: 'alex' })
      assert.deepStrictEqual(detail.chain, ['team', 'full'])
      const builtin = detail.effective.plugins?.builtin ?? {}
      assert.isFalse(builtin['tracing']?.enabled)
      assert.isFalse(builtin['backlog']?.enabled)
      assert.isTrue(builtin['budgets']?.enabled)
      const loop = yield* Effect.flip(fixture.profiles.get({ name: 'loop-a' }))
      assert.strictEqual(loop._tag, 'ProfileUnknown')
      assert.include(loop.message, 'loop-a → loop-b → loop-a')
    }),
  )
})

describe('user profiles: operations', () => {
  live('create, use (installation and this project), diff against the defaults and another profile, remove clears the choice', () =>
    Effect.gen(function* () {
      const fixture = yield* setup()
      const reserved = yield* Effect.flip(fixture.profiles.create({ name: 'full' }))
      assert.strictEqual(reserved._tag, 'ProfileRefused')
      const created = yield* fixture.profiles.create({ name: 'alex', enable: ['backlog', 'budgets'], approvals: 'full-access', description: 'me' })
      assert.strictEqual(created.place, 'project')
      assert.deepStrictEqual(
        created.diff.map(row => [row.key, row.value]),
        [
          ['approvals.mode', 'full-access'],
          ['budgets.enabled', true],
          ['backlog.enabled', true],
        ],
      )
      const again = yield* Effect.flip(fixture.profiles.create({ name: 'alex' }))
      assert.include(again.message, 'already exists')
      const unknown = yield* Effect.flip(fixture.profiles.create({ name: 'x', enable: ['nope'] }))
      assert.include(unknown.message, 'no built-in plugin is named nope')

      const used = yield* fixture.profiles.use({ name: 'alex' })
      assert.deepInclude(used, { name: 'alex', previous: null, key: 'profile.default' })
      assert.strictEqual(used.active?.name, 'alex')
      assert.isTrue((yield* fixture.profiles.list({})).chosen)
      const perProject = yield* fixture.profiles.use({ name: 'minimal', thisProject: true })
      assert.strictEqual(perProject.active?.selectedBy, 'installation-project')

      const versus = yield* fixture.profiles.diff({ name: 'alex', against: 'full' })
      assert.deepInclude(
        versus.rows.find(row => row.key === 'tracing.enabled'),
        { value: false, base: true },
      )

      // An agent may not switch to a profile that changes the approval mode.
      const agent = yield* Effect.flip(
        fixture.profiles.use({ name: 'alex' }).pipe(withInvocation({ participant: { id: 'agent:default', kind: 'agent' }, scope: {}, correlationId: 'c' })),
      )
      assert.strictEqual(agent._tag, 'ConfigScopeRefused')

      const removed = yield* fixture.profiles.remove({ name: 'alex' })
      assert.deepStrictEqual(removed.cleared, ['profile.default'])
      assert.strictEqual((yield* fixture.boot()).config.profile?.name, 'minimal')
    }),
  )

  live('export → import round trip: preview writes nothing, apply needs confirm, the copy resolves to the same settings', () =>
    Effect.gen(function* () {
      const fixture = yield* setup()
      yield* fixture.profiles.create({ name: 'alex', extends: 'full', enable: ['backlog'], approvals: 'auto-edit', theme: 'light' })
      const exported = yield* fixture.profiles.export({ name: 'alex' })
      assert.isTrue(exported.share.startsWith('maoprofile1.'))
      const preview = yield* fixture.profiles.import({ share: exported.share, name: 'alex-copy', place: 'home' })
      assert.isFalse(preview.applied)
      assert.isFalse(preview.replaces)
      assert.isFalse((yield* fixture.store.listProfiles({ project: null })).includes('alex-copy'))
      const refused = yield* Effect.flip(fixture.profiles.import({ share: exported.share, name: 'alex-copy', apply: true }))
      assert.strictEqual(refused._tag, 'ConfigConfirmationRequired')
      const applied = yield* fixture.profiles.import({ share: exported.share, name: 'alex-copy', place: 'home', apply: true, confirm: true })
      assert.isTrue(applied.applied)
      const original = yield* fixture.profiles.get({ name: 'alex' })
      const copy = yield* fixture.profiles.get({ name: 'alex-copy' })
      assert.deepStrictEqual(copy.effective, original.effective)
      assert.deepStrictEqual(copy.diff, original.diff)
      assert.strictEqual(copy.document.theme, 'light')
      // The document form and a flattened (`resolved`) export carry the same settings.
      const flat = yield* fixture.profiles.export({ name: 'alex', resolved: true })
      assert.isUndefined(flat.document.extends)
      assert.deepStrictEqual(flat.document.config, original.effective)
      const garbled = yield* Effect.flip(fixture.profiles.import({ document: { format: 'maocode.profile', version: 2, name: 'x' } }))
      assert.strictEqual(garbled._tag, 'ConfigImportInvalid')
    }),
  )
})

describe('user profiles in a runtime', () => {
  live('a profile switches built-ins at boot; ids this entry point does not ship are skipped, not fatal', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-profiles-runtime-' })
      const home = path.join(root, 'home')
      yield* fs.makeDirectory(path.join(home, 'profiles'), { recursive: true })
      yield* fs.writeFileString(
        path.join(home, 'profiles', 'alex.json'),
        JSON.stringify(profile('alex', { config: { plugins: { builtin: { backlog: { enabled: true }, 'not-shipped-here': { enabled: true } } } } })),
      )
      const environment = ConfigProvider.layer(ConfigProvider.fromEnv({ env: { MAOCODE_HOME: home, MAOCODE_PROFILE: 'alex' } }))
      yield* Effect.gen(function* () {
        const kernel = yield* Kernel
        const info = yield* kernel.invoke(runtimeInfo, {})
        assert.include(info.plugins.builtin, 'backlog')
        const listed = yield* kernel.invokeEncoded('profiles.list', {})
        assert.include(JSON.stringify(listed), '"selectedBy":"invocation"')
      }).pipe(Effect.provide(local({ project: null, builtins, pluginLoad: 'off' }).pipe(Layer.provide(environment))))
    }),
    // Boots a whole local runtime (SQLite, every built-in): about 2 s alone on a loaded machine.
    10_000,
  )
})
