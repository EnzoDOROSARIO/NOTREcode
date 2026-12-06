import { PageCommands } from '@maocode/runtime-contracts/page-commands'
import type { UiContribution } from '@maocode/runtime-contracts/ui'
import { Schema } from 'effect'

/**
 * The comments' UI as data, in the shape `ui.contributions` lists, so the palette, WebMCP, a replay and the TUI read
 * what each part does without loading it.
 */

/**
 * Beside a message's Copy (`timeline.message.meta`): Comment, with the count of open discussions once there are any, and
 * the discussions in a popover (a sheet on a phone). Linear's and Figma's comment thread, GitHub's Resolve conversation.
 */
export const messageComments = {
  _tag: 'SlotItem',
  plugin: 'comments',
  slot: 'timeline.message.meta',
  id: 'comments.message',
  title: 'Comments',
  after: ['timestamps.message'],
  source: { _tag: 'Island', module: '@maocode/comments/ui/message' },
} satisfies UiContribution

export const pageCommands = [
  {
    _tag: 'PageCommand',
    plugin: 'comments',
    id: 'page.comments.add',
    title: 'Comment on a message',
    description:
      'Comment on one message of the focused thread for the people sharing it (the agent never reads comments): a new discussion, or a reply when `replyTo` names a comment of it. Run only when the user asked.',
    input: PageCommands.input(
      Schema.Struct({ message: Schema.NonEmptyString, text: Schema.NonEmptyString, replyTo: Schema.optionalKey(Schema.NonEmptyString) }),
    ),
    authority: 'human',
    needsThread: true,
    run: {
      _tag: 'Operation',
      operation: 'comments.add',
      input: { thread: '{threadId}', message: '{input.message}', text: '{input.text}', replyTo: '{input.replyTo}' },
    },
  },
  {
    _tag: 'PageCommand',
    plugin: 'comments',
    id: 'page.comments.resolve',
    title: 'Resolve a discussion',
    description: 'Resolve (`resolved: true`) or reopen one discussion of the focused thread, named by any of its comments. Run only when the user asked.',
    input: PageCommands.input(Schema.Struct({ comment: Schema.NonEmptyString, resolved: Schema.Boolean })),
    authority: 'human',
    needsThread: true,
    run: { _tag: 'Operation', operation: 'comments.resolve', input: { thread: '{threadId}', comment: '{input.comment}', resolved: '{input.resolved}' } },
  },
] as const satisfies ReadonlyArray<UiContribution>
