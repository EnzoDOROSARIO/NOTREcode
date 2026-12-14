import type { CopiedFile } from '@notrecode/web-plugin/clipboard'
import { Effect } from 'effect'
import { attachmentReads } from '@notrecode/web-plugin/attachment-reads'
import type { KernelClient } from '@notrecode/web-plugin/client'
import { maxBytes, type Pending } from '@notrecode/threads/web/attachments'

/**
 * Putting back the files a message carried (owner 2026-12-12: Copy carries a message's attachments and annotations, and
 * pasting it into the composer gives them back; a queued message taken back to edit gives them back the same way). Their
 * Markdown references are readable but useless to the next message, so the composer takes the bytes instead: each file's
 * stored artifact is read back as the data URL a picked file becomes, and a file the store no longer holds is named
 * instead of silently dropped.
 *
 * Its own chunk, fetched with the first paste of a copied message (`thread-view-part.ts`), so the composer's chunk carries
 * neither this read nor the artifacts' contract.
 */

/** What reading a copied message's files came to: the attachments the composer takes, and the files it could not read. */
interface RestoredFiles {
  readonly items: ReadonlyArray<Pending>
  /** The files the store no longer holds (pruned, or from another installation), named for the notice. */
  readonly unreadable: ReadonlyArray<string>
}

/** The data URL a `Pending` attachment holds: exactly the shape a picked file reads as (`HtmlFiles.readAsDataUrl`). */
const dataUrlOf = (input: { readonly mediaType: string; readonly base64: string }): string => `data:${input.mediaType};base64,${input.base64}`

/**
 * One file as a pending attachment: its artifact read back whole (a picture, a note, a PDF), or `undefined` when the store
 * has no bytes for it. A file that is not an `artifact:` uri is left to its Markdown reference in the draft. A picture the
 * original message named by `@ImageN` keeps that name, so its words still point at it.
 */
const restoredFile = (client: KernelClient['Service'], file: CopiedFile & { readonly imageRef?: string }): Effect.Effect<Pending | undefined> => {
  if (!file.uri.startsWith('artifact:')) return Effect.succeed(undefined)
  return attachmentReads
    .of()
    .get(client, { id: file.uri.slice('artifact:'.length), include: 'base64' })
    .pipe(
      Effect.map(found => {
        if (found.base64 === null || found.artifact.size > maxBytes) return undefined
        const pending = {
          name: file.name === '' ? (found.artifact.name ?? 'pasted') : file.name,
          mediaType: found.artifact.mediaType,
          size: found.artifact.size,
          dataUrl: dataUrlOf({ mediaType: found.artifact.mediaType, base64: found.base64 }),
        }
        return file.imageRef === undefined ? pending : { ...pending, imageRef: file.imageRef }
      }),
      Effect.catch(() => Effect.succeed(undefined)),
    )
}

/** Every file a message carried, read back in the order the message held them. */
export const restoredFiles = Effect.fn('paste restore')(function* (
  client: KernelClient['Service'],
  input: { readonly files: ReadonlyArray<CopiedFile & { readonly imageRef?: string }> },
) {
  const read = yield* Effect.forEach(input.files, file => Effect.map(restoredFile(client, file), pending => ({ file, pending })), { concurrency: 4 })

  return {
    items: read.flatMap(entry => (entry.pending === undefined ? [] : [entry.pending])),
    unreadable: read.flatMap(entry => (entry.pending === undefined ? [entry.file.name === '' ? entry.file.uri : entry.file.name] : [])),
  } satisfies RestoredFiles
})
