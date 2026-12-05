// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { ThreadDiff, reviewsThreadComment, reviewsThreadDiff } from '@maocode/reviews/thread-diff'
import { fsReadImage } from '@maocode/tools-core/contracts'
import { Effect, Exit, Option, Schema } from 'effect'
import scenes from '../../../plugins/reviews/ui/scenes.ts'
import { SceneIndex } from '../../../tooling/ui-scenes/discovery.ts'
import { SceneKernel } from '../../../tooling/ui-scenes/kernel.ts'

/**
 * The scene tooling against the real Review island's declaration: each fixture answers `reviews.threadDiff` and decodes
 * through that operation's own output Schema, a call the scene does not answer is refused with the kernel's failure, and
 * the error and empty states say what the panel shows. A renamed operation or a drifted shape fails here, not in a
 * capture nobody reads.
 */

const scene = (id: string) => {
  const found = scenes.scenes.find(each => each.id === id)
  assert.isDefined(found, `scene ${id} is declared`)
  return found
}

const kernelFor = (id: string) => Effect.runSync(SceneKernel.make({ scene: id, fixtures: scene(id).fixtures }))

const diffInput: typeof reviewsThreadDiff.input.Type = { threadId: 'thread-review-scene' }

const failureOf = <A, E extends { readonly message: string }>(effect: Effect.Effect<A, E>): E =>
  Option.getOrThrow(Exit.findErrorOption(Effect.runSync(Effect.exit(effect))))

const answerOf = <A, E extends { readonly message: string }>(effect: Effect.Effect<A, E>): A => {
  const exit = Effect.runSync(Effect.exit(effect))
  if (Exit.isFailure(exit)) throw new Error(`the scene refused a call it declares: ${failureOf(effect).message}`)
  return exit.value
}

describe('Review scenes', () => {
  it('declares the entry states plus a phone viewport, each named for the plugin that owns it', () => {
    assert.deepStrictEqual(
      scenes.scenes.map(each => `${each.id} ${each.state} ${each.viewport}`),
      [
        'reviews-thread-diff-empty empty desktop',
        'reviews-thread-diff-loading loading desktop',
        'reviews-thread-diff-error error desktop',
        'reviews-thread-diff populated desktop',
        'reviews-thread-diff-phone phone phone',
        'reviews-changed-image populated desktop',
      ],
    )
    assert.deepStrictEqual(SceneIndex.ids([{ file: 'plugins/reviews/ui/scenes.ts', scenes }]), [
      'reviews-changed-image',
      'reviews-thread-diff',
      'reviews-thread-diff-empty',
      'reviews-thread-diff-error',
      'reviews-thread-diff-loading',
      'reviews-thread-diff-phone',
    ])
  })

  it('the populated scene decodes as reviews.threadDiff’s own output: the files, the totals and the pending comment', () => {
    const diff = answerOf(kernelFor('reviews-thread-diff').client.invoke(reviewsThreadDiff, diffInput))
    assert.deepStrictEqual(
      diff.files.map(file => `${file.path} ${file.status} +${file.additions} -${file.deletions}${file.binary ? ' binary' : ''}`),
      ['src/app.ts modified +3 -1', 'src/lib/read.ts renamed +0 -0', 'assets/logo.png added +0 -0 binary'],
    )
    assert.deepStrictEqual(diff.stats, { files: 3, additions: 3, deletions: 1, binary: 1 })
    assert.deepStrictEqual(
      diff.comments.map(comment => `${comment.file}:${comment.line} ${comment.side} hunk ${comment.hunk} ${comment.delivered ? 'sent' : 'pending'}`),
      ['src/app.ts:4 new hunk 0 pending'],
    )
    // The island reads the answer straight into its Loaded message: the same shape, by construction.
    assert.strictEqual(Schema.decodeUnknownSync(ThreadDiff)(diff).files.length, 3)
  })

  it('the image scene opens on the added image and answers fs.readImage with a PNG the panel draws', () => {
    const kernel = kernelFor('reviews-changed-image')
    const diff = answerOf(kernel.client.invoke(reviewsThreadDiff, diffInput))
    assert.strictEqual(diff.files[0]?.path, 'assets/logo.png')
    const image = answerOf(kernel.client.invoke(fsReadImage, { path: 'assets/logo.png', thread: 'thread-review-scene' }))
    assert.strictEqual(image.mediaType, 'image/png')
    assert.strictEqual(atob(image.base64).slice(1, 4), 'PNG')
  })

  it('the empty scene says which command creates the workspace instead of drawing an empty diff', () => {
    const diff = answerOf(kernelFor('reviews-thread-diff-empty').client.invoke(reviewsThreadDiff, diffInput))
    assert.strictEqual(diff.source, 'none')
    assert.deepStrictEqual(diff.files, [])
    assert.include(diff.note ?? '', 'mao workspaces create')
  })

  it('the error scene fails reviews.threadDiff with the message the panel shows, as the kernel’s own failure', () => {
    const kernel = kernelFor('reviews-thread-diff-error')
    assert.include(failureOf(kernel.client.invoke(reviewsThreadDiff, diffInput)).message, 'change set failed')
    assert.deepStrictEqual(kernel.refusedCalls(), [])
  })

  it('the loading scene answers nothing, and a call it does not declare is refused outside it', () => {
    const loading = kernelFor('reviews-thread-diff-loading')
    assert.include(
      failureOf(loading.client.invoke(reviewsThreadDiff, diffInput)).message,
      'reviews.threadDiff has no answer in scene reviews-thread-diff-loading',
    )
    assert.deepStrictEqual(
      loading.refusedCalls().map(refusal => refusal.operation),
      ['reviews.threadDiff'],
    )
    const phone = failureOf(
      kernelFor('reviews-thread-diff-phone').client.invoke(reviewsThreadComment, { threadId: 'thread-review-scene', file: 'src/app.ts', line: 4, body: 'x' }),
    )
    assert.include(phone.message, 'reviews.threadComment has no answer in scene reviews-thread-diff-phone')
  })
})
