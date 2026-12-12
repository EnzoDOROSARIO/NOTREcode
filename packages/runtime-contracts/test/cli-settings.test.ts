import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { installationHomeOf, readFileSettings, RenamedEnvironmentRefusal } from '../src/cli-settings.ts'
import { renamedEnvironmentRefusal } from '../src/home-environment.ts'

/** A scratch home holding `config.json` with `text`, removed with the test's scope. */
const homeWith = (text: string | undefined) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-cli-settings-' })
    if (text !== undefined) yield* fs.writeFileString(path.join(home, 'config.json'), text)
    return home
  })

describe('the pre-boot settings reader', () => {
  it.effect('resolves --home and NOTRECODE_HOME to the same absolute home', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      const viaFlag = installationHomeOf({ env: { HOME: '/users/ana' }, path, home: 'homes/a' })
      const viaEnv = installationHomeOf({ env: { HOME: '/users/ana', NOTRECODE_HOME: 'homes/a' }, path })
      assert.strictEqual(viaFlag, viaEnv)
      assert.isTrue(path.isAbsolute(viaFlag ?? ''))
      assert.strictEqual(installationHomeOf({ env: { HOME: '/users/ana' }, path }), '/users/ana/.notrecode')
      assert.isUndefined(installationHomeOf({ env: {}, path }))
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('names the one fix when a renamed variable still picks a home or a project', () =>
    Effect.sync(() => {
      assert.strictEqual(
        renamedEnvironmentRefusal({ env: { MAOCODE_HOME: '/var/lib/maocode' } }),
        'MAOCODE_HOME is set but NOTREcode reads NOTRECODE_HOME: set NOTRECODE_HOME=<same path> (or unset MAOCODE_HOME)',
      )
      assert.strictEqual(
        renamedEnvironmentRefusal({ env: { MAOCODE_PROJECT: '/work/maocode' } }),
        'MAOCODE_PROJECT is set but NOTREcode reads NOTRECODE_PROJECT: set NOTRECODE_PROJECT=<same path> (or unset MAOCODE_PROJECT)',
      )
      // Both set: the name NOTREcode reads wins, so nothing is refused.
      assert.isUndefined(renamedEnvironmentRefusal({ env: { MAOCODE_HOME: '/old', NOTRECODE_HOME: '/new' } }))
      // An empty value is how a unit clears a variable, so it means unset on either side.
      assert.isUndefined(renamedEnvironmentRefusal({ env: { MAOCODE_HOME: '', HOME: '/users/ana' } }))
      assert.isUndefined(renamedEnvironmentRefusal({ env: { NOTRECODE_HOME: '/new' } }))
    }),
  )

  it.effect('the home resolver refuses an old-only environment instead of resolving the default home', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      // Both set: the new name picks the home, and the old one is not consulted.
      assert.strictEqual(installationHomeOf({ env: { MAOCODE_HOME: '/old', NOTRECODE_HOME: '/new' }, path }), '/new')
      // Neither: the default home, exactly as before.
      assert.strictEqual(installationHomeOf({ env: { HOME: '/users/ana' }, path }), '/users/ana/.notrecode')
      // Old only: the resolver throws the refusal every pre-boot reader inherits, rather than the default home.
      const thrown = (() => {
        try {
          installationHomeOf({ env: { MAOCODE_HOME: '/var/lib/maocode', HOME: '/users/ana' }, path })
          return undefined
        } catch (error) {
          return error
        }
      })()
      assert.instanceOf(thrown, RenamedEnvironmentRefusal)
      assert.strictEqual(
        thrown instanceof RenamedEnvironmentRefusal ? thrown.message : '',
        'MAOCODE_HOME is set but NOTREcode reads NOTRECODE_HOME: set NOTRECODE_HOME=<same path> (or unset MAOCODE_HOME)',
      )
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('reads tui.mouse and the cli section from one file', () =>
    Effect.gen(function* () {
      const home = yield* homeWith(JSON.stringify({ tui: { mouse: false }, cli: { defaultInterface: 'tui' } }))
      const read = yield* readFileSettings({ home })
      assert.isFalse(read.settings.tui?.mouse)
      assert.strictEqual(read.settings.cli?.defaultInterface, 'tui')
      assert.isUndefined(read.malformed)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('answers the defaults for a missing file, and names a malformed one', () =>
    Effect.gen(function* () {
      const missing = yield* readFileSettings({ home: yield* homeWith(undefined) })
      assert.deepStrictEqual(missing, { settings: {}, malformed: undefined })
      const home = yield* homeWith('{"cli": {"defaultInterface": 3}}')
      const malformed = yield* readFileSettings({ home })
      assert.deepStrictEqual(malformed.settings, {})
      assert.include(malformed.malformed ?? '', 'config.json')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
