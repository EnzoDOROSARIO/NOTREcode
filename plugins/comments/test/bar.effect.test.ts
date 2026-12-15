// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { BarMessage, commentBarComponent, ConfigureBar, PostComment } from '../src/ui/bar.ts'
import { commentBar } from '../src/ui-metadata.ts'

/**
 * The commenter's Comment bar (multiplayer M8): in the composer's place, for a person who may comment but not send to the
 * agent, a field that comments on the thread's latest message (GitHub Mobile's sticky Comment bar), never a draft the
 * agent reads.
 */

const field = Locator.attr('data-comment-bar', 'field')
const send = Locator.attr('data-comment-bar', 'send')

const scene = Effect.gen(function* () {
  const s = yield* HtmlScene.make(commentBarComponent, {})

  s.expectHas(ConfigureBar.make())
  s.resolve(ConfigureBar, BarMessage.Configured({ threadId: 't1' }))
  return s
})

describe('the Comment bar', () => {
  it("stands in for the reader's View only line, and only for a commenter", () => {
    assert.strictEqual(commentBar.slot, 'thread.composer')
    assert.strictEqual(commentBar.replace, 'core:reader')
    assert.deepStrictEqual(commentBar.when, [{ param: 'reader', equals: 'comment' }])
  })

  it.effect('comments on the latest message and clears; a failure keeps the words and says so', () =>
    Effect.gen(function* () {
      const s = yield* scene
      s.expect(field).toHaveAttribute('aria-label', 'Comment on the latest message')
      s.expect(send).toHaveAttribute('disabled', '')
      s.type(field, '  why not a lock? ')
      s.click(send)
      s.expectHas(PostComment.make({ threadId: 't1', text: 'why not a lock?' }))
      s.resolve(PostComment, BarMessage.Failed({ message: 'The server refused it. Try again.' }))
      s.expect(Locator.attr('data-comment-bar', 'error')).toHaveText('The server refused it. Try again.')
      s.expect(field).toHaveValue('  why not a lock? ')
      s.click(send)
      s.resolve(PostComment, BarMessage.Posted())
      s.expect(field).toHaveValue('')
      s.expect(Locator.attr('data-comment-bar', 'error')).toBeAbsent()
    }),
  )
})
