import { assert, describe, it } from '@effect/vitest'
import { Checkpoint, CheckpointDiffResult, checkpointsDiff, checkpointsList } from '@maocode/checkpoints/contracts'
import { Effect, Exit, Option, Schema } from 'effect'
import scenes from '../../../plugins/checkpoints/ui/scenes.ts'
import { SceneIndex } from '../../../tooling/ui-scenes/discovery.ts'
import { SceneKernel } from '../../../tooling/ui-scenes/kernel.ts'

/**
 * The Checkpoints panel from its scenes (`plugins/checkpoints/ui/scenes.ts`, plans/sandbox.md chunk A): the thread's rewind
 * points and what changed since one, decoded through `checkpoints.list` and `checkpoints.diff`'s own Schemas by the
 * scene's fake kernel — the same fixtures the browser showcase and the screenshot runner draw.
 *
 * The panel reads its thread from the island's `threadId` param, which the viewer answers with the scene's one thread, so
 * this test asks with that thread too. The three kinds a checkpoint covers — JJ metadata, member repositories and stored
 * files — are each a row the panel draws, and one Rewind restores them; a scene answers the reads it declares and nothing
 * more.
 */

/** The scenes the reads use, as the declaration holds them. */
const fixtureScene = (id: string) => {
  const found = scenes.scenes.find(each => each.id === id)
  assert.isDefined(found, `scene ${id} is declared`)
  return found
}

const kernelFor = (id: string) => Effect.runSync(SceneKernel.make({ scene: id, fixtures: fixtureScene(id).fixtures }))

/** The thread every scene draws: the one `apps/web/sandbox/islands.ts` hands the panel as its param. */
const threadId = 't1'

const listInput: typeof checkpointsList.input.Type = { threadId }
const diffInput: typeof checkpointsDiff.input.Type = { checkpointId: 'ck_0001' }

/** The failure a faked call ended with, whatever kind of failure it is: the kernel resolves it, the scene refuses it. */
const failureOf = <A, E>(effect: Effect.Effect<A, E>): E => Option.getOrThrow(Exit.findErrorOption(Effect.runSync(Effect.exit(effect))))

/** The rows a scene shows, decoded through the operation's own Schema: a drifted fixture fails here, not in a capture. */
const rowsOf = (scene: string): ReadonlyArray<Checkpoint> =>
  Schema.decodeUnknownSync(Schema.Array(Checkpoint))(Effect.runSync(kernelFor(scene).client.invoke(checkpointsList, listInput)))

const diffOf = (scene: string): CheckpointDiffResult =>
  Schema.decodeUnknownSync(CheckpointDiffResult)(Effect.runSync(kernelFor(scene).client.invoke(checkpointsDiff, diffInput)))

describe('the Checkpoints panel from its scenes', () => {
  it('declares the entry states plus a phone viewport, each named for the plugin that owns it', () => {
    assert.deepStrictEqual(
      scenes.scenes.map(each => `${each.id} ${each.state} ${each.viewport}`),
      [
        'checkpoints-empty empty desktop',
        'checkpoints-loading loading desktop',
        'checkpoints-error error desktop',
        'checkpoints-populated populated desktop',
        'checkpoints-phone phone phone',
      ],
    )
    assert.deepStrictEqual(SceneIndex.ids([{ file: 'plugins/checkpoints/ui/scenes.ts', scenes }]), [
      'checkpoints-empty',
      'checkpoints-error',
      'checkpoints-loading',
      'checkpoints-phone',
      'checkpoints-populated',
    ])
  })

  it('the populated scene is three rewind points, one per kind a checkpoint covers, newest first', () => {
    const rows = rowsOf('checkpoints-populated')
    assert.deepStrictEqual(
      rows.map(row => `${row.id} ${row.threadId} ${row.kind} seq ${row.messageSeq} ${row.label ?? 'unlabelled'}`),
      ['ck_0003 t1 jj seq 21 unlabelled', 'ck_0002 t1 repos seq 14 before the rename', 'ck_0001 t1 blobs seq 7 files only'],
    )
    assert.deepStrictEqual(
      rows.map(row => `${row.repos.length} repo(s) ${row.fileCount} file(s) ${row.byteCount} B${row.truncated ? ' truncated' : ''}`),
      ['0 repo(s) 0 file(s) 0 B', '2 repo(s) 0 file(s) 0 B', '0 repo(s) 4 file(s) 8192 B truncated'],
    )
  })

  it('the diff the panel draws is the files, the bounded patch and the messages after the checkpoint', () => {
    const diff = diffOf('checkpoints-populated')
    assert.deepStrictEqual(
      diff.files.map(file => `${file.path} ${file.change} +${file.additions} -${file.deletions}`),
      ['src/app.ts modified +3 -1', 'src/lib/read.ts added +8 -0'],
    )
    assert.include(diff.patch, '+const read = (path: string) => path')
    assert.isFalse(diff.patchTruncated)
    assert.deepStrictEqual(diff.conversation, { newMessages: 2, latestSeq: 23, truncated: false })
  })

  it('the empty scene answers no rewind point, which is the panel’s one empty line', () => {
    assert.deepStrictEqual(rowsOf('checkpoints-empty'), [])
  })

  it('the error scene fails checkpoints.list with the message the panel shows, as the kernel’s own failure', () => {
    const kernel = kernelFor('checkpoints-error')
    assert.include(failureOf(kernel.client.invoke(checkpointsList, listInput)).message, 'database is locked')
    assert.deepStrictEqual(kernel.refusedCalls(), [])
  })

  it('the loading scene answers nothing, and a rewind is refused outside the scene that declares it', () => {
    const loading = kernelFor('checkpoints-loading')
    assert.include(failureOf(loading.client.invoke(checkpointsList, listInput)).message, 'checkpoints.list has no answer in scene checkpoints-loading')
    assert.deepStrictEqual(
      loading.refusedCalls().map(refusal => refusal.operation),
      ['checkpoints.list'],
    )
    // The populated scene shows the diff button's answer and the list: a rewind is a write it never fakes.
    const populated = kernelFor('checkpoints-populated')
    assert.deepStrictEqual(rowsOf('checkpoints-populated').length, 3)
    assert.include(
      failureOf(populated.client.invokeById('checkpoints.rewind', { checkpointId: 'ck_0001', confirm: true })).message,
      'checkpoints.rewind has no answer in scene checkpoints-populated',
    )
  })
})
