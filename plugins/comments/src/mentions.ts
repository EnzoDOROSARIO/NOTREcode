import { contribute } from '@notrecode/kernel/contribution'
import { type Kernel } from '@notrecode/kernel/kernel-service'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import type { ParticipantRef } from '@notrecode/threads/contracts'
import { Effect } from 'effect'
import { commentsAdd } from './contracts.ts'

/** A comment as a text whose `@name` mentions an inbox records: the shape the inbox's `mentionObservers` hands over. */
interface CommentMention {
  readonly id: string
  readonly thread: string
  readonly author: ParticipantRef
  readonly onBehalfOf: ParticipantRef | null
  readonly text: string
  readonly title: string
}

/**
 * The inbox's observer of `comments.add`, wired by the composition (`mentionObservers`), so the comments plugin never
 * imports the inbox and the inbox never imports comments: each comment's mentions become `mentioned` rows titled with the
 * commenter's name. With the comments plugin off the observer binds to nothing (`whenLoaded`).
 */
export const commentMentions = (record: (mention: CommentMention) => Effect.Effect<void, never, Kernel>) =>
  whenLoaded(
    contribute(commentsAdd).observe({
      name: 'comment-mentions',
      tap: event =>
        event._tag === 'Succeeded'
          ? record({
              id: event.output.id,
              thread: event.output.thread,
              author: { id: event.output.author.id, kind: event.output.author.kind, installation: event.output.author.installation },
              onBehalfOf: null,
              text: event.output.text,
              title: `${event.output.author.name ?? event.output.author.id} mentioned you in a comment`,
            })
          : Effect.void,
    }),
  )
