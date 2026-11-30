import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { builtinPlugins, UserProfileFile } from '@maocode/runtime'
import { Effect, FileSystem, Path, Schema } from 'effect'

/**
 * plans/17 UP4: the committed `.maocode/profiles/alex.json` maps the user's daily DSH setup onto maocode settings.
 * Nothing decoded it, so a plugin id the profile names — a built-in renamed, a DSH package mapped to a name no plugin
 * answers to, a typo — stayed in the file and `mao profiles use alex` would drop it in silence.
 *
 * Two rules: the file is a `maocode.profile` document the runtime Schema reads, and every plugin id it names under
 * `config.plugins.builtin` is either a built-in of this build or named in the profile's own `notes` (which is where the
 * unported DSH plugins and the settings a build does not carry yet are written down, with their reason).
 */

const repositoryRoot = `${import.meta.dirname}/../../..`
const profileFile = `${repositoryRoot}/.maocode/profiles/alex.json`

/** Whether a note names the plugin: a whole token, so `workspace` matches `workspace.autoWorkspace`, `goalz` nowhere. */
const namedInNotes = (notes: ReadonlyArray<string>, id: string) => notes.some(note => new RegExp(`(?<![a-z0-9-])${id}(?![a-z0-9-])`, 'u').test(note))

describe('.maocode/profiles/alex.json', () => {
  it.effect('decodes as a maocode.profile document the runtime reads', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const text = yield* fs.readFileString(path.join(profileFile))
      const profile = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(UserProfileFile))(text)
      assert.strictEqual(profile.format, 'maocode.profile')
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
})
