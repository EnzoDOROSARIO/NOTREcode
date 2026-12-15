// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import type { Comment } from '@notrecode/comments/contracts'
import { Effect } from 'effect'
import { CommentsMessage, Configure, commentsComponent, Popover, WriteComment } from '../src/ui/message.ts'
import { messageComments, pageCommands } from '../src/ui-metadata.ts'

/**
 * The Comment island drawn from data: what each person sees beside a message (nothing, Comment, a count of open
 * discussions), the popover's discussions, and every write as a typed command whose answer returns through the watch.
 */

const author = (id: string, name: string) => ({ id, kind: 'human' as const, installation: null, name })

const comment = (id: string, over: Partial<Comment> = {}): Comment => ({
  id,
  thread: 't1',
  anchor: { kind: 'message', id: 'm1', excerpt: 'Use a queue for the retries' },
  parent: null,
  author: author('guest:inv:1', 'Lee'),
  text: `comment ${id}`,
  createdAt: 1_000,
  resolvedAt: null,
  resolvedBy: null,
  ...over,
})

const watched = (comments: ReadonlyArray<Comment>, canComment: boolean) =>
  CommentsMessage.Watched({ answer: { thread: 't1', comments, canComment }, now: 61_000 })

const trigger = Locator.attr('data-comments', 'open')
const popover = Locator.attr('data-comments', 'popover')
const field = Locator.attr('data-comments', 'field')

const scene = Effect.gen(function* () {
  const s = yield* HtmlScene.make(commentsComponent, {})

  s.expectHas(Configure.make())
  s.resolve(Configure, CommentsMessage.Configured({ threadId: 't1', messageId: 'm1', excerpt: 'Use a queue for the retries' }))
  return s
})

describe('the Comment island', () => {
  it('sits beside the message time, and its writes are page commands', () => {
    assert.strictEqual(messageComments.slot, 'timeline.message.meta')
    assert.deepStrictEqual(messageComments.after, ['timestamps.message'])
    assert.deepStrictEqual(
      pageCommands.map(command => command.id),
      ['page.comments.add', 'page.comments.resolve'],
    )
  })

  it.effect('draws Comment for a commenter, nothing for a viewer with nothing to read, and a viewer reads without a field', () =>
    Effect.gen(function* () {
      const s = yield* scene
      s.expect(trigger).toBeAbsent()
      s.subscription('comments', watched([], true))
      s.expect(trigger).toHaveAttribute('aria-label', 'Comment')
      s.click(trigger)
      s.expectMount(Popover({}))
      s.expect(Locator.attr('data-comments-excerpt', '')).toHaveText('Use a queue for the retries')
      // Notion's and Linear's empty card: the quote and a one-line field, no "No comments yet" body.
      s.expect(Locator.text('No comments yet')).toBeAbsent()
      s.expect(field).toHaveAttribute('placeholder', 'Add a comment…')
      s.expect(field).toHaveAttribute('rows', '1')
      s.expect(Locator.attr('data-comments', 'audience')).toHaveText('Only people see comments, not the agent')
      s.expect(Locator.attr('data-comments', 'send')).toHaveAttribute('aria-label', 'Send comment')
      s.expect(Locator.attr('data-comments', 'send')).toHaveAttribute('disabled', '')
      s.type(field, 'why a queue?')
      s.expect(Locator.attr('data-comments', 'send')).toHaveAttribute('disabled', false)

      const viewer = yield* scene
      viewer.subscription('comments', watched([], false))
      viewer.expect(trigger).toBeAbsent()
      viewer.subscription('comments', watched([comment('c1'), comment('c9', { anchor: { kind: 'message', id: 'm2', excerpt: '' } })], false))
      viewer.expect(trigger).toHaveText('1')
      viewer.expect(trigger).toHaveAttribute('aria-label', '1 open comment')
      viewer.click(trigger)
      viewer.expectMount(Popover({}))
      viewer.expect(Locator.attr('data-comment', 'c1')).toExist()
      viewer.expect(Locator.attr('data-comment', 'c9')).toBeAbsent()
      viewer.expect(field).toBeAbsent()
      viewer.expect(Locator.attr('data-discussion-resolve', 'resolve')).toBeAbsent()
    }),
  )

  it.effect('opens the discussions under the message words; Enter comments, Reply replies, Resolve resolves and Reopen reopens', () =>
    Effect.gen(function* () {
      const s = yield* scene
      s.subscription('comments', watched([comment('c1'), comment('c2', { parent: 'c1', author: author('owner', 'Sam'), text: 'a lock blocks' })], true))
      s.click(trigger)
      s.expectMount(Popover({}))
      s.expect(popover).toExist()
      s.expect(Locator.attr('data-comments-excerpt', '')).toHaveText('Use a queue for the retries')
      s.expect(Locator.attr('data-comment', 'c2')).toHaveText('Sam1m agoa lock blocks')

      s.type(field, '  @Sam why not?  ')
      s.keydown(field, 'Enter')
      s.expectHas(WriteComment.make({ threadId: 't1', write: { _tag: 'Add', message: 'm1', text: '@Sam why not?', replyTo: null } }))
      s.resolve(WriteComment, CommentsMessage.Answered({ cleared: true }))
      s.expect(field).toHaveValue('')

      s.click(Locator.attr('data-discussion-reply', 'c1'))
      s.expect(Locator.attr('data-comments', 'replying')).toHaveText('Replying to Lee×')
      s.expect(field).toHaveAttribute('placeholder', 'Reply to Lee…')
      s.type(field, 'agreed')
      s.click(Locator.attr('data-comments', 'send'))
      s.expectHas(WriteComment.make({ threadId: 't1', write: { _tag: 'Add', message: 'm1', text: 'agreed', replyTo: 'c1' } }))
      s.resolve(WriteComment, CommentsMessage.Answered({ cleared: true }))

      s.click(Locator.attr('data-discussion-resolve', 'resolve'))
      s.expectHas(WriteComment.make({ threadId: 't1', write: { _tag: 'Resolve', comment: 'c1', resolved: true } }))
      s.resolve(WriteComment, CommentsMessage.Answered({ cleared: false }))
      s.subscription('comments', watched([comment('c1', { resolvedAt: 2_000, resolvedBy: author('owner', 'Sam') })], true))
      s.expect(Locator.attr('data-discussion-resolved', '')).toHaveText('Resolved by Sam')
      // Folded to one line under the open discussions; a press opens its comments again.
      s.expect(Locator.attr('data-comment', 'c1')).toBeAbsent()
      s.click(Locator.attr('data-discussion-fold', 'show'))
      s.expect(Locator.attr('data-comment', 'c1')).toExist()
      s.expect(trigger).toHaveAttribute('aria-label', 'Comments, all resolved')
      s.click(Locator.attr('data-discussion-resolve', 'reopen'))
      s.expectHas(WriteComment.make({ threadId: 't1', write: { _tag: 'Resolve', comment: 'c1', resolved: false } }))
      s.resolve(WriteComment, CommentsMessage.Failed({ message: 'refused. Try again.' }))
      s.expect(Locator.attr('role', 'alert')).toHaveText('refused. Try again.')

      s.click(Locator.attr('data-comments', 'close'))
      s.expect(popover).toBeAbsent()
    }),
  )
})
