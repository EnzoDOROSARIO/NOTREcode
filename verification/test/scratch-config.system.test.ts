import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { Scratch } from '../src/scratch/instance.ts'

/**
 * `up --config key=value` writes through the real `notre config set` on the scratch home, so each value is decoded by its
 * setting's own Schema. Each case spawns the CLI (a cold boot takes seconds on a loaded machine), hence the timeout.
 */
const timeout = 120_000

const InstallationFile = Schema.fromJsonString(
  Schema.Struct({
    server: Schema.Struct({ port: Schema.Number }),
    plugins: Schema.Struct({ builtin: Schema.Struct({ 'chat-bridge': Schema.Struct({ config: Schema.Struct({ discordGuild: Schema.String }) }) }) }),
  }),
)

const withScratch = <A, E, R>(body: (state: { home: string; user: string; project: string; scriptFile: string }) => Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectory({ prefix: 'notrecode-scratch-config-test-' })
    const state = {
      home: path.join(root, 'home'),
      user: path.join(root, 'user'),
      project: path.join(root, 'project'),
      scriptFile: path.join(root, 'turns.json'),
    }
    for (const directory of [state.home, state.user, state.project]) yield* fs.makeDirectory(directory, { recursive: true })
    return yield* Effect.ensuring(body(state), fs.remove(root, { recursive: true, force: true }).pipe(Effect.ignore))
  }).pipe(Effect.provide(NodeServices.layer))

describe('scratch up --config', () => {
  it.effect(
    'writes each setting as its Schema reads it: a digit-only id stays text, a port becomes a number',
    () =>
      withScratch(state =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const written = yield* Scratch.seedConfig({ entries: ['chat-bridge.discordGuild=123456789012345678', 'server.port=8123'], state })
          assert.deepStrictEqual(written, ['chat-bridge.discordGuild', 'server.port'])
          const file = yield* Schema.decodeUnknownEffect(InstallationFile)(yield* fs.readFileString(`${state.home}/config.json`))
          assert.strictEqual(file.plugins.builtin['chat-bridge'].config.discordGuild, '123456789012345678')
          assert.strictEqual(file.server.port, 8123)
        }),
      ),
    timeout,
  )

  it.effect(
    'refuses an unknown key by name, with the suggestion `notre config set` makes',
    () =>
      withScratch(state =>
        Effect.gen(function* () {
          const error = yield* Effect.flip(Scratch.seedConfig({ entries: ['chat-bridge.discordGild=1'], state }))
          assert.include(error.message, '--config chat-bridge.discordGild was refused')
          assert.include('hint' in error ? error.hint : '', 'Did you mean chat-bridge.')
        }),
      ),
    timeout,
  )

  it.effect(
    'refuses an invalid value by key and never prints it, since a secret setting holds a reference',
    () =>
      withScratch(state =>
        Effect.gen(function* () {
          const error = yield* Effect.flip(Scratch.seedConfig({ entries: ['chat-bridge.discordToken=raw-token-that-must-never-print'], state }))
          assert.include(error.message, '--config chat-bridge.discordToken was refused')
          assert.notInclude(`${error.message} ${'hint' in error ? error.hint : ''}`, 'raw-token-that-must-never-print')
        }),
      ),
    timeout,
  )

  it.effect('refuses an entry that is not key=value before running anything', () =>
    withScratch(state =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(Scratch.seedConfig({ entries: ['chat-bridge.discordGuild'], state }))
        assert.include(error.message, '--config chat-bridge.discordGuild is not key=value')
      }),
    ),
  )
})
