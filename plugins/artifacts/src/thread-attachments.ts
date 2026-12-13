import { contribute } from '@notrecode/kernel/contribution'
import { type InvokeError } from '@notrecode/kernel/errors'
import { type Kernel } from '@notrecode/kernel/kernel-service'
import { MessageAttachmentFailed, type MessagePart, messagesSend } from '@notrecode/threads/contracts'
import { Effect } from 'effect'
import type { Artifact, ArtifactPutInput, ArtifactRejected, ArtifactStorageFailure } from './contracts.ts'

type Put = (input: ArtifactPutInput) => Effect.Effect<Artifact, ArtifactRejected | ArtifactStorageFailure | InvokeError, Kernel>

/**
 * `messages.send` with `attachments`: each one is stored (pinned, tagged with the thread) through `artifacts.put`, so
 * its guards apply, and becomes an `AttachmentRef` part after the given parts. The threads plugin never sees bytes.
 */
export const threadsAttachments = (options: { readonly put: Put }) => [
  contribute(messagesSend).prepare({
    name: 'store-attachments',
    map: input =>
      Effect.gen(function* () {
        const attachments = input.attachments ?? []
        if (attachments.length === 0) return input
        const refs = yield* Effect.forEach(attachments, (attachment, index) =>
          options
            .put({
              ...(attachment.path === undefined ? {} : { path: attachment.path }),
              ...(attachment.url === undefined ? {} : { url: attachment.url }),
              ...(attachment.base64 === undefined ? {} : { base64: attachment.base64 }),
              ...(attachment.text === undefined ? {} : { text: attachment.text }),
              ...(attachment.name === undefined ? {} : { name: attachment.name }),
              ...(attachment.mediaType === undefined || !/^[\w.+-]+\/[\w.+-]+$/.test(attachment.mediaType) ? {} : { mediaType: attachment.mediaType }),
              thread: input.thread,
              pinned: true,
            })
            .pipe(
              Effect.map((artifact): MessagePart => ({
                _tag: 'AttachmentRef',
                uri: artifact.uri,
                mediaType: artifact.mediaType,
                ...(artifact.name === null ? {} : { name: artifact.name }),
                size: artifact.size,
              })),
              Effect.catchTags({
                ArtifactRejected: error => Effect.fail(new MessageAttachmentFailed({ message: `attachment ${index + 1}: ${error.message}`, hint: error.hint })),
                ArtifactStorageFailure: error =>
                  Effect.fail(new MessageAttachmentFailed({ message: `attachment ${index + 1}: ${error.message}`, hint: error.hint })),
              }),
            ),
        )

        return { thread: input.thread, parts: [...input.parts, ...refs] }
      }).pipe(Effect.withSpan('artifacts attach', { attributes: { count: input.attachments?.length ?? 0 } })),
  }),
]
