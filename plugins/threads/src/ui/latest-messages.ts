import { KernelClient } from '@notrecode/web-plugin/client'
import { Effect, Stream } from 'effect'
import { type MessagesEvent, messagesWatch } from '../contracts.ts'
import { readPerWindow } from './read-per-window.ts'

/**
 * A thread's newest message, then each new one: the one `messages.watch` the header chips, the subagent rows and the
 * cards follow to know the thread changed. The feed is a snapshot then its changes, so it asks the transport client to
 * replay what a late reader missed: a page holds one server stream per thread however many readers follow it.
 * The timeline's own watch already brings each message, so this one asks its `outline`: who wrote it and the kinds of its
 * extension parts, no body.
 */
export const latestMessages = (threadId: string) =>
  Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(messagesWatch, { thread: threadId, tail: 1, view: 'outline' }, { replay: true }))))

/**
 * When a reader of the thread should read again: on an event that `changes` its read, at most once per window. A running
 * agent writes several messages a second, and a reader mounted late gets every event the page saw since the watch opened.
 * `late`: what it reads is written just after the message, so it reads once more when the thread rests.
 */
export const threadChanged = (options: { readonly thread: string; readonly changes: (event: MessagesEvent) => boolean; readonly late?: boolean }) =>
  latestMessages(options.thread).pipe(Stream.filter(options.changes), readPerWindow({ late: options.late ?? false }))
