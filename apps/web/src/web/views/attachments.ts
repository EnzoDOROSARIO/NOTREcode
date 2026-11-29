import { Schema, Stream } from 'effect'

/** A file picked, dropped or pasted into the composer, read as a data URL until the message is sent. */
export const Pending = Schema.Struct({ name: Schema.String, mediaType: Schema.String, size: Schema.Number, dataUrl: Schema.String })
export type Pending = typeof Pending.Type

/** A browser `File` in a Message: never encoded, only checked, so the Message union keeps decoding without services. */
export const PickedFile = Schema.declare(
  (value: unknown): value is globalThis.File => typeof globalThis.File !== 'undefined' && value instanceof globalThis.File,
)

/** The artifact store's default limit; the server enforces its configured one. */
export const maxBytes = 20 * 1024 * 1024
export const maxPending = 16

const imageTypes: ReadonlySet<string> = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
const isImage = (mediaType: string) => imageTypes.has(mediaType)

/**
 * Images pasted while this thread's composer has focus (text pastes go to the textarea as usual): every thread tab
 * listens, so the paste goes to the panel whose composer holds the focus.
 */
const pastedFiles = (threadId: string): Stream.Stream<ReadonlyArray<globalThis.File>> =>
  typeof document === 'undefined'
    ? Stream.empty
    : Stream.fromEventListener<ClipboardEvent>(document, 'paste').pipe(
        Stream.filter(() => {
          const composer = document.activeElement?.closest('[data-part="composer"]')
          return composer !== null && composer !== undefined && composer.closest('[data-thread-panel]')?.getAttribute('data-thread-panel') === threadId
        }),
        Stream.map(event => [...(event.clipboardData?.files ?? [])]),
        Stream.filter(files => files.length > 0),
      )

const sizeLabel = (size: number) => (size < 1024 ? `${size} B` : size < 1024 * 1024 ? `${Math.round(size / 1024)} KB` : `${(size / 1024 / 1024).toFixed(1)} MB`)

/** What decides an image and a paste, and a file's size as the composer's tray and the timeline write it. */
export class Attachments {
  static readonly isImage = isImage
  static readonly pasted = pastedFiles
  static readonly sizeLabel = sizeLabel
}
