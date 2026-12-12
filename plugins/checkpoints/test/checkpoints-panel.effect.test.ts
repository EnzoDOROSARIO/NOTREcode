import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import Island, { Checkpoints, CheckpointsNoDeps, CheckpointsMessage, LoadCheckpoints } from '../src/ui/checkpoints.ts'
import { checkpointsPanel } from '../src/ui-metadata.ts'

/**
 * Checkpoints is the checkpoints plugin's own panel kind (audit finding 3): one per thread, read from the panel's `threadId`, contributed
 * from its `./ui/checkpoints` island under the id layouts and links already name, so the page carries none of it.
 */

describe('Checkpoints is the checkpoints plugin’s panel', () => {
  it('is a per-thread panel kind drawn by the plugin’s island', () => {
    assert.deepInclude(checkpointsPanel, { plugin: 'checkpoints', id: 'checkpoints', multiple: true })
    assert.deepStrictEqual(checkpointsPanel.params, ['threadId'])
    assert.deepStrictEqual(checkpointsPanel.source, { _tag: 'Island', module: '@notrecode/checkpoints/ui/checkpoints' })
    assert.strictEqual(Island.component, Checkpoints)
  })

  // Writing-plugins rule 7: two panels of the kind (two threads) keep their own read and their own failure.
  it.effect('two panels keep their own state: a failed read in one leaves the other’s answer alone', () =>
    Effect.gen(function* () {
      const first = yield* HtmlScene.make(CheckpointsNoDeps, {})
      const second = yield* HtmlScene.make(CheckpointsNoDeps, {})
      first.resolve(LoadCheckpoints, CheckpointsMessage.Failed({ message: 'boom' }))
      second.resolve(LoadCheckpoints, CheckpointsMessage.Loaded({ threadId: 't2', checkpoints: [] }))
      first.expect(HtmlLocator.role('alert')).toExist()
      second.expect(HtmlLocator.role('alert')).toBeAbsent()
    }),
  )
})
