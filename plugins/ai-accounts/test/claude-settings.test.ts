import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { writeClaudeAvailableModels } from '../src/claude-settings.ts'

/**
 * The models an installation allows, written into the account's Claude profile before a turn: its `availableModels` (and
 * `enforceAvailableModels`) in that profile's `settings.json`. Claude Code applies the list to its own `/model` picker and
 * refuses a `/fast` toggle that would switch the session onto a model outside it, which is what stops fast mode from
 * moving a thread off the model it asked for (checked on claude 2.1.354: a profile whose settings name
 * `claude-opus-5-6` and `claude-haiku-5-5` answers `initialize` with `default`, `opus` and `haiku` only).
 *
 * The file is the person's, in a profile NOTEcode owns: only those two keys are ours, and every other key is written back
 * as it was read.
 */
const allowed = ['claude-opus-5-6', 'claude-haiku-5-5']

const Settings = Schema.Record(Schema.String, Schema.Json)
const decode = Schema.decodeUnknownSync(Schema.fromJsonString(Settings))

describe('a Claude profile’s available models', () => {
  it.layer(NodeServices.layer)(it => {
    const scratch = Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const profile = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-claude-settings-' })

      return { fs, profile }
    })

    const write = (profile: string, models: ReadonlyArray<string>) => writeClaudeAvailableModels(profile, models).pipe(Effect.provide(NodeServices.layer))

    const read = (fs: FileSystem.FileSystem, path: Path.Path, profile: string) => Effect.map(fs.readFileString(path.join(profile, 'settings.json')), decode)

    it.effect('writes the allow-list into a profile that has no settings yet', () =>
      Effect.gen(function* () {
        const { fs, profile } = yield* scratch
        const path = yield* Path.Path
        yield* write(profile, allowed)
        assert.deepStrictEqual(yield* read(fs, path, profile), { availableModels: allowed, enforceAvailableModels: true })
      }),
    )

    it.effect('keeps every other key of the person’s settings, and rewrites the two it owns', () =>
      Effect.gen(function* () {
        const { fs, profile } = yield* scratch
        const path = yield* Path.Path
        const file = path.join(profile, 'settings.json')
        yield* fs.writeFileString(
          file,
          `${JSON.stringify({ availableModels: ['claude-opus-4-8', 'claude-sonnet-5-6'], model: 'claude-sonnet-5-6', permissions: { allow: ['Bash'] } })}\n`,
        )
        yield* write(profile, allowed)
        assert.deepStrictEqual(yield* read(fs, path, profile), {
          availableModels: allowed,
          enforceAvailableModels: true,
          model: 'claude-sonnet-5-6',
          permissions: { allow: ['Bash'] },
        })
      }),
    )

    it.effect('a file that already says it is left untouched, and an empty list claims nothing', () =>
      Effect.gen(function* () {
        const { fs, profile } = yield* scratch
        const path = yield* Path.Path
        const file = path.join(profile, 'settings.json')
        yield* write(profile, allowed)
        const written = yield* fs.readFileString(file)
        // The same list again writes nothing: the bytes, and so the file's mtime, stay as they were.
        yield* write(profile, allowed)
        assert.strictEqual(yield* fs.readFileString(file), written, 'a second write of the same list changes nothing')
        // Nobody said what to allow: no file is written at all.
        const other = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-claude-settings-' })
        yield* write(other, [])
        assert.isFalse(yield* fs.exists(path.join(other, 'settings.json')), 'an empty list writes no settings')
      }),
    )

    it.effect('a broken settings file is never replaced with half of it', () =>
      Effect.gen(function* () {
        const { fs, profile } = yield* scratch
        const path = yield* Path.Path
        const file = path.join(profile, 'settings.json')
        yield* fs.writeFileString(file, '{ not json')
        yield* write(profile, allowed)
        assert.strictEqual(yield* fs.readFileString(file), '{ not json', 'an unreadable file is left as it is')
      }),
    )
  })
})
