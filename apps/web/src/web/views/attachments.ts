import { maxAttachmentsPerMessage } from '@maocode/threads/contracts'
import { Effect, Queue, Schema, Stream } from 'effect'

/** A file picked, dropped or pasted into the composer, read as a data URL until the message is sent. */
export const Pending = Schema.Struct({ name: Schema.String, mediaType: Schema.String, size: Schema.Number, dataUrl: Schema.String })
export type Pending = typeof Pending.Type

/** A browser `File` in a Message: never encoded, only checked, so the Message union keeps decoding without services. */
export const PickedFile = Schema.declare(
  (value: unknown): value is globalThis.File => typeof globalThis.File !== 'undefined' && value instanceof globalThis.File,
)

/** The artifact store's default limit; the server enforces its configured one. */
export const maxBytes = 20 * 1024 * 1024
export const maxPending = maxAttachmentsPerMessage

const imageTypes: ReadonlySet<string> = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
const isImage = (mediaType: string) => imageTypes.has(mediaType)

/** A paste the listener caught: its files, and the composer panel it happened in when it happened in one. */
interface Pasted {
  readonly files: ReadonlyArray<globalThis.File>
  /** The thread panel of the composer under the event, absent when the event landed outside every composer. */
  readonly panel: string | undefined
}

/** The composer holding the focus, when it belongs to `threadId`: a paste goes to that panel, not to every open tab. */
const holderOf = (threadId: string) => {
  const composer = document.activeElement?.closest('[data-part="composer"]')
  return composer !== null && composer !== undefined && composer.closest('[data-thread-panel]')?.getAttribute('data-thread-panel') === threadId
}

/**
 * Images pasted while this thread's composer has focus (text pastes go to the textarea as usual): every thread tab
 * listens, so the paste goes to the panel whose composer holds the focus.
 *
 * The files are read inside the listener, not later in the stream: a real paste's `clipboardData` is emptied when the
 * event's dispatch ends, so a screenshot read one task later is an empty list and the paste is lost. The panel is the
 * event's own composer, since that is the one a person pasted into; an event dispatched on the document, which has no
 * composer above it, falls back to the composer holding the focus.
 */
const pastedFiles = (threadId: string): Stream.Stream<ReadonlyArray<globalThis.File>> =>
  typeof document === 'undefined'
    ? Stream.empty
    : Stream.callback<Pasted>(queue =>
        Effect.acquireRelease(
          Effect.sync(() => {
            const listener = (event: ClipboardEvent) => {
              const files = [...(event.clipboardData?.files ?? [])]
              if (files.length === 0) return
              const composer = event.target instanceof Element ? event.target.closest('[data-part="composer"]') : null
              Queue.offerUnsafe(queue, { files, panel: composer?.closest('[data-thread-panel]')?.getAttribute('data-thread-panel') ?? undefined })
            }
            document.addEventListener('paste', listener)
            return listener
          }),
          listener => Effect.sync(() => document.removeEventListener('paste', listener)),
        ),
      ).pipe(
        Stream.filter(pasted => (pasted.panel === undefined ? holderOf(threadId) : pasted.panel === threadId)),
        Stream.map(pasted => pasted.files),
      )

const sizeLabel = (size: number) => (size < 1024 ? `${size} B` : size < 1024 * 1024 ? `${Math.round(size / 1024)} KB` : `${(size / 1024 / 1024).toFixed(1)} MB`)

/** What decides an image and a paste, and a file's size as the composer's tray and the timeline write it. */
export class Attachments {
  static readonly isImage = isImage
  static readonly pasted = pastedFiles
  static readonly sizeLabel = sizeLabel
}
