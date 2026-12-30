import { Effect, Schema } from 'effect'
import { extractText, getDocumentProxy, getMeta } from 'unpdf'

type PDFDocumentProxy = Awaited<ReturnType<typeof getDocumentProxy>>

/** Characters read from one PDF; past it the pages still unread are left out and `complete` is false. */
const maxChars = 2_000_000

export interface PdfText {
  readonly title: string | null
  /** Pages the PDF has. */
  readonly total: number
  /** The text of the pages read, in order: page n is at index n - 1. An empty string is a page with no text. */
  readonly pages: ReadonlyArray<string>
  readonly complete: boolean
}

export class PdfReadFailed extends Schema.TaggedError<PdfReadFailed>()('PdfReadFailed', {
  reason: Schema.Literals(['damaged', 'password', 'no-text']),
  /** What the caller can do instead, in the user's words. */
  hint: Schema.String,
}) {}

const failed = (reason: PdfReadFailed['reason']) =>
  new PdfReadFailed({
    reason,
    hint:
      reason === 'password'
        ? 'Find a public copy of it.'
        : reason === 'no-text'
          ? 'Look for an HTML version of it.'
          : 'Open the URL in a browser, or look for an HTML version of it.',
  })

/** `isEvalSupported` is read by pdf.js but missing from unpdf's type: a named value passes it without a cast. */
const options = { verbosity: 0, isEvalSupported: false }

const isControl = (code: number) => (code < 0x20 && code !== 0x09 && code !== 0x0a) || code === 0x7f

const cleanPage = (text: string) =>
  Array.from(text, character => (isControl(character.charCodeAt(0)) ? '' : character))
    .join('')
    .trimEnd()

const isPassword = (error: unknown) => typeof error === 'object' && error !== null && 'name' in error && error.name === 'PasswordException'

const reasonOf = (error: unknown) => failed(isPassword(error) ? 'password' : 'damaged')

/** A failure to read the title is not a failure of the fetch: the title is then null. */
const titleOf = (document: PDFDocumentProxy) =>
  Effect.tryPromise({ try: () => getMeta(document), catch: reasonOf }).pipe(
    Effect.map(meta => meta.info.Title?.trim() ?? ''),
    Effect.map(title => (title === '' ? null : title)),
    Effect.orElseSucceed(() => null),
  )

const pageText = (document: PDFDocumentProxy, number: number) =>
  Effect.tryPromise({ try: () => extractText(document, { pages: [number], mergePages: true }), catch: reasonOf }).pipe(
    Effect.map(result => cleanPage(result.text)),
  )

const readDocument = Effect.fn('pdf text read')(function* (document: PDFDocumentProxy) {
  const total = document.numPages
  if (total === 0) return yield* failed('damaged')

  const title = yield* titleOf(document)
  const pages: Array<string> = []
  let chars = 0
  while (pages.length < total && chars < maxChars) {
    const text = yield* pageText(document, pages.length + 1)
    pages.push(text)
    chars += text.length
  }
  if (pages.every(text => text === '')) return yield* failed('no-text')

  const pdf: PdfText = { title, total, pages, complete: pages.length === total }
  return pdf
})

/** The text of a PDF from its bytes, page by page. The bytes are the only input: the PDF's address never reaches pdf.js. */
export const readPdf = (bytes: Uint8Array): Effect.Effect<PdfText, PdfReadFailed> =>
  Effect.acquireUseRelease(Effect.tryPromise({ try: () => getDocumentProxy(bytes.slice(), options), catch: reasonOf }), readDocument, document =>
    Effect.tryPromise({ try: () => document.loadingTask.destroy(), catch: reasonOf }).pipe(Effect.ignore),
  )
