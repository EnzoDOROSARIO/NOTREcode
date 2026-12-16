import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'

/**
 * The self-improve skill tells an agent what counts as recurring; the plugin's defaults decide it. The skill said
 * 3 threads / 10 hits after the defaults were lowered to 2 / 3, so a retro could drop a single-thread signal the
 * plugin itself marks recurring.
 */
describe('the self-improve skill docs', () => {
  it.effect('state the plugin defaults for a recurring signal', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = path.resolve(import.meta.dirname, '../../..')
      const settings = yield* fs.readFileString(path.join(root, 'plugins/self-improve/src/settings.ts'))
      const found = /export const defaultThresholds = \{ threads: (\d+), hits: (\d+) \}/u.exec(settings)
      assert.isDefined(found, 'plugins/self-improve/src/settings.ts declares defaultThresholds')
      const thresholds = `≥${found?.[1] ?? ''} threads or ≥${found?.[2] ?? ''} hits`
      for (const file of ['.agents/skills/self-improve/SKILL.md', '.agents/skills/self-improve/references/loop.md']) {
        const text = yield* fs.readFileString(path.join(root, file))
        assert.include(text, thresholds, `${file} spells the current recurring defaults (${thresholds}) from plugins/self-improve/src/settings.ts`)
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
