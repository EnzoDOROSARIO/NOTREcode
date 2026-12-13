import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { pluginsDisable, pluginsEnable, pluginsList } from '../src/contracts.ts'
import { scratch, session } from './harness.ts'

const boots = 30_000

const JsonObject = Schema.Record(Schema.String, Schema.Json)

/** A home whose installation selects `profile`, with a user profile `mine` stored in it. */
const homeWith = (profile: string) =>
  Effect.gen(function* () {
    const dirs = yield* scratch
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(path.join(dirs.home, 'profiles'), { recursive: true })
    yield* fs.writeFileString(path.join(dirs.home, 'profiles', 'mine.json'), JSON.stringify({ format: 'notrecode.profile', version: 1, name: 'mine' }))
    yield* fs.writeFileString(path.join(dirs.home, 'config.json'), JSON.stringify({ profile: { default: profile } }))

    const read = (file: string) => Effect.flatMap(fs.readFileString(file), Schema.decodeUnknownEffect(Schema.fromJsonString(JsonObject)))
    return { dirs, read, profileFile: path.join(dirs.home, 'profiles', 'mine.json'), installationFile: path.join(dirs.home, 'config.json') }
  })

describe('a plugin switch saved to the active profile (portability R15)', () => {
  it.live(
    'scope profile writes the switch into the user profile, live, and leaves the installation file alone',
    () =>
      Effect.gen(function* () {
        const home = yield* homeWith('mine')
        yield* session({
          home: home.dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const enabled = yield* kernel.invoke(pluginsEnable, { id: 'prompt-stash', scope: 'profile' })
            assert.deepInclude(enabled.files[0], { file: home.profileFile })
            assert.deepStrictEqual((yield* home.read(home.profileFile))['config'], { plugins: { builtin: { 'prompt-stash': { enabled: true } } } })
            assert.deepStrictEqual(yield* home.read(home.installationFile), { profile: { default: 'mine' } })
            assert.strictEqual((yield* kernel.invoke(pluginsList, { query: 'prompt-stash' })).find(row => row.id === 'prompt-stash')?.status, 'enabled')
            yield* kernel.invoke(pluginsDisable, { id: 'prompt-stash', scope: 'profile' })
            assert.deepStrictEqual((yield* home.read(home.profileFile))['config'], { plugins: { builtin: { 'prompt-stash': { enabled: false } } } })
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'a built-in profile is never written: the refusal says how to make one from it',
    () =>
      Effect.gen(function* () {
        const home = yield* homeWith('minimal')
        yield* session({
          home: home.dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const refused = yield* Effect.flip(kernel.invoke(pluginsEnable, { id: 'prompt-stash', scope: 'profile' }))
            assert.include(refused.message, 'minimal is a built-in profile')
            assert.include(refused.hint, 'notre profiles create <name> --extends minimal')
          }),
        })
      }).pipe(Effect.provide(NodeServices.layer)),
    boots,
  )
})
