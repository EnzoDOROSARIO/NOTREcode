import { Story } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { Clone, CloneDialogEvents, CloneDialogMessage, CloneDialogNoDeps } from '../src/ui/clone-dialog.ts'

/**
 * Clone a repository… as data (`ui/clone-dialog.ts`): the folder follows the repository until the person edits it, Clone
 * runs `projects.clone` on the page's machine, its progress is drawn while it runs, and the cloned folder closes the
 * dialog. The real clone is `clone.system.test.ts`.
 */
describe('Clone a repository…', () => {
  it.effect('names the folder after the repository, clones it with jj on the chosen machine and hands back the folder', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(CloneDialogNoDeps, { id: 'clone', host: 'box', parent: '~/dev', source: '' })
      s.send(CloneDialogMessage.TypedSource({ value: 'effect-ts/effect' }))
      assert.strictEqual(s.model.destination, '~/dev/effect')
      s.send(CloneDialogMessage.PressedClone())
        .expectExact(Clone.make({ host: 'box', source: 'effect-ts/effect', destination: '~/dev/effect', vcs: 'jj' }))
        .keepPending(Clone)
      assert.deepStrictEqual(s.model.progress, { stage: 'connecting', percent: null })
      s.send(CloneDialogMessage.Progressed({ progress: { stage: 'receiving', percent: 42 } }))
      assert.deepStrictEqual(s.model.progress, { stage: 'receiving', percent: 42 })
      s.resolve(Clone, CloneDialogMessage.Cloned({ path: '/home/me/dev/effect' })).emitted(CloneDialogEvents.Closed({ path: '/home/me/dev/effect' }))
    }),
  )

  it.effect('keeps a folder the person typed, clones with git when picked, and a failure stays open with its words', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(CloneDialogNoDeps, { id: 'clone', host: '', parent: '~', source: 'git@github.com:a/app.git' })
      assert.strictEqual(s.model.destination, '~/app', 'a pasted source names the folder at once')
      s.send(CloneDialogMessage.TypedDestination({ value: '~/work/app' }))
      s.send(CloneDialogMessage.TypedSource({ value: 'git@github.com:a/other.git' }))
      assert.strictEqual(s.model.destination, '~/work/app')
      s.send(CloneDialogMessage.PickedVcs({ vcs: 'git' }))
      s.send(CloneDialogMessage.PressedClone()).expectExact(
        Clone.make({ host: '', source: 'git@github.com:a/other.git', destination: '~/work/app', vcs: 'git' }),
      )
      s.resolve(Clone, CloneDialogMessage.Failed({ message: 'CloneFailed: Permission denied (publickey)' }))
      assert.strictEqual(s.model.cloning, '')
      assert.include(s.model.error, 'publickey')
      s.send(CloneDialogMessage.PressedClose()).emitted(CloneDialogEvents.Closed({ path: '' }))
    }),
  )
})
