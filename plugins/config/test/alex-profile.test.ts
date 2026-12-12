import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { builtinPlugins, ProjectConfigFile, UserProfileFile } from '@notrecode/runtime'
import { Effect, FileSystem, Path, Result, Schema } from 'effect'

/**
 * plans/17 UP4: the committed `.notrecode/profiles/alex.json` maps the user's daily DSH setup onto notrecode settings.
 * Nothing decoded it, so a plugin id the profile names — a built-in renamed, a DSH package mapped to a name no plugin
 * answers to, a typo — stayed in the file and `notre profiles use alex` would drop it in silence.
 *
 * Three rules: the file is a `notrecode.profile` document the runtime Schema reads, every plugin id it names under
 * `config.plugins.builtin` is either a built-in of this build or named in the profile's own `notes` (which is where the
 * unported DSH plugins and the settings a build does not carry yet are written down, with their reason), and every
 * plugin switch it carries decodes against that built-in's own config Schema.
 *
 * The third rule is the one the 16:10 notification landing needed: it removed `inbox.desktopNotifications` (delivery
 * moved to `notification-os`, pre-release, no migration) while the committed profile still set it, and nothing read a
 * profile's plugin config before the boot did: `notre doctor` and `notre serve --restart` then refused the whole
 * configuration with `Expected no excess property — at ["desktopNotifications"]`, naming a key and no file.
 */

const repositoryRoot = `${import.meta.dirname}/../../..`
const projectDir = `${repositoryRoot}/.notrecode`
const profilesDir = `${projectDir}/profiles`
const profileFile = `${profilesDir}/alex.json`

/** Whether a note names the plugin: a whole token, so `workspace` matches `workspace.autoWorkspace`, `goalz` nowhere. */
const namedInNotes = (notes: ReadonlyArray<string>, id: string) => notes.some(note => new RegExp(`(?<![a-z0-9-])${id}(?![a-z0-9-])`, 'u').test(note))

describe('.notrecode/profiles/alex.json', () => {
  it.effect('decodes as a notrecode.profile document the runtime reads', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const text = yield* fs.readFileString(path.join(profileFile))
      const profile = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(UserProfileFile))(text)
      assert.strictEqual(profile.format, 'notrecode.profile')
      assert.strictEqual(profile.version, 1)
      assert.strictEqual(profile.name, 'alex')
      assert.strictEqual(profile.extends, 'full')
      assert.isAtLeast((profile.notes ?? []).length, 1, 'the notes are where an unported switch is written down')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('names only plugins this build has, or plugins its notes account for', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const text = yield* fs.readFileString(profileFile)
      const profile = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(UserProfileFile))(text)
      const builtins = new Set(builtinPlugins.map(entry => entry.id))
      const notes = profile.notes ?? []
      const named = Object.keys(profile.config?.plugins?.builtin ?? {})
      assert.isAtLeast(named.length, 1, 'a profile that switches nothing on maps nothing')
      const orphans = named.filter(id => !builtins.has(id) && !namedInNotes(notes, id))
      assert.deepStrictEqual(orphans, [], `these plugin ids are neither a built-in nor named in the profile's notes: ${orphans.join(', ')}`)
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  /**
   * The boot decodes `plugins.builtin.<id>.config` with `onExcessProperty: 'error'` (`builtin()` in the runtime), so a
   * setting a plugin no longer has is a refused boot, not a warning. Every committed layer that carries plugin switches
   * — every `.notrecode/profiles/*.json`, and the project's own `.notrecode/config.json` when it exists — is decoded the same
   * way here, and a failure names the file and the key.
   */
  it.effect('decodes every committed plugin switch against that built-in Schema', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const names = (yield* fs.readDirectory(profilesDir)).filter(name => name.endsWith('.json')).sort()
      assert.isAtLeast(names.length, 1, 'no committed profile is checked: .notrecode/profiles/*.json is the layer this guards')
      const layers: Array<{ readonly file: string; readonly switches: ProfileSwitches }> = []
      for (const name of names) {
        const file = `.notrecode/profiles/${name}`
        const text = yield* fs.readFileString(path.join(profilesDir, name))
        layers.push({
          file,
          switches: yield* Schema.decodeUnknownEffect(Schema.fromJsonString(UserProfileFile))(text).pipe(
            Effect.map(document => document.config),
            Effect.mapError(error => new Error(`${file} is not a \`notrecode.profile\` document: ${error.message}`)),
          ),
        })
      }
      const projectConfig = path.join(projectDir, 'config.json')
      if (yield* fs.exists(projectConfig)) {
        const text = yield* fs.readFileString(projectConfig)
        layers.push({
          file: '.notrecode/config.json',
          switches: yield* Schema.decodeUnknownEffect(Schema.fromJsonString(ProjectConfigFile))(text).pipe(
            Effect.mapError(error => new Error(`.notrecode/config.json is not a project config document: ${error.message}`)),
          ),
        })
      }
      const builtinById = new Map(builtinPlugins.map(entry => [entry.id, entry]))
      const problems: Array<string> = []
      let decoded = 0
      for (const layer of layers) {
        for (const [id, entry] of Object.entries(layer.switches?.plugins?.builtin ?? {})) {
          const builtin = builtinById.get(id)
          // An id this build does not ship is skipped, as the boot skips it; the test above decides whether it may stay.
          if (builtin?.configSchema === undefined) continue
          decoded += 1
          const result = yield* Effect.result(
            Schema.decodeUnknownEffect(builtin.configSchema)(entry.config ?? {}, { onExcessProperty: 'error', errors: 'all' }),
          )
          if (Result.isFailure(result)) problems.push(`${layer.file}: plugins.builtin.${id}.config is invalid: ${result.failure.message}`)
        }
      }
      assert.isAtLeast(decoded, 1, 'no committed plugin config was decoded: fix the layers this guard reads, not the guard')
      assert.deepStrictEqual(
        problems,
        [],
        'migrate each named key with the plugin that removed it (or delete the switch), so `notre doctor` and `notre serve` boot',
      )
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})

/** The shape every layer shares: `config` in a profile, the same key in a project's config file. */
type ProfileSwitches = { readonly plugins?: { readonly builtin?: Readonly<Record<string, { readonly config?: Schema.Json }>> } } | undefined
