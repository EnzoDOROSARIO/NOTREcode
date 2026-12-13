import type { Quote } from '@notrecode/threads/contracts'
import { type CopiedFile, type CopiedMessage, CopiedMessages, type CopiedQuote } from '@notrecode/web-plugin/clipboard'
import type { Types } from 'effect'
import type { FileRef } from '@notrecode/threads/timeline'

/**
 * What a message's Copy puts on the clipboard: its text, then the passages it quotes with the person's comments
 * (annotations), then its files as Markdown references. Copied as Markdown so a paste elsewhere keeps the structure --
 * the quotes as blockquotes, an image as `![name](uri)` and any other file as a link. The first image is also offered to
 * the clipboard as a picture (`copyRich`, where the browser allows it), and the whole message as the machine-readable
 * format a paste into this app's own composer reads back (`message`, `@notrecode/web-plugin/clipboard`).
 */

export interface MessageCopyPayload {
  /** The Markdown the clipboard holds as its text. */
  readonly text: string
  /** The first image file's uri (an `artifact:` one), or `''` when the message has no image: what copyRich may put on the clipboard as a picture. */
  readonly imageUri: string
  /** The same message for our own paste, as the JSON the `application/x-notrecode-message` type carries. */
  readonly message: string
}

/** A quote's lines as one blockquote, its comment in the same block: what a chat app's Copy writes for a quoted reply. */
const quoteBlock = (quote: Quote): string =>
  [...quote.text.split('\n').map(line => `> ${line}`), ...(quote.comment === '' ? [] : ['>', `> Comment: ${quote.comment}`])].join('\n')

/** A file as a Markdown reference: an image is an image, anything else a link, both named by the file's own name. */
const fileRef = (file: FileRef): string => `${file.mediaType.startsWith('image/') ? '!' : ''}[${file.name === '' ? file.uri : file.name}](${file.uri})`

/** A file as the copied message carries it: the `@ImageN` it answers to only when it had one. */
const copiedFile = (file: FileRef): CopiedFile => {
  const copied: Types.Mutable<CopiedFile> = { uri: file.uri, name: file.name, mediaType: file.mediaType, size: file.size ?? 0 }
  if (file.imageRef !== undefined) copied.imageRef = file.imageRef
  return copied
}

/** A quoted passage as the copied message carries it: its file, lines and side only when the passage had them. */
const copiedQuote = (quote: Quote): CopiedQuote => {
  const copied: Types.Mutable<CopiedQuote> = { text: quote.text, comment: quote.comment, messageId: quote.messageId }
  if (quote.path !== undefined) copied.path = quote.path
  if (quote.startLine !== undefined) copied.startLine = quote.startLine
  if (quote.endLine !== undefined) copied.endLine = quote.endLine
  if (quote.side !== undefined) copied.side = quote.side
  return copied
}

/** The message as our own paste reads it: its words alone, its files and its quoted passages, typed for the clipboard. */
const copiedMessage = (input: { readonly text: string; readonly files: ReadonlyArray<FileRef>; readonly quotes: ReadonlyArray<Quote> }): CopiedMessage => ({
  version: 1,
  text: input.text.trim(),
  files: input.files.map(copiedFile),
  quotes: input.quotes.map(copiedQuote),
})

/**
 * Copy's tip, in what this page can really copy: a page without a rich clipboard (plain HTTP has no secure context)
 * copies the Markdown only, so images go as links and the tip names the way to copy pictures.
 */
export const messageCopyTip = (input: { readonly imagesCopy: boolean }): string =>
  input.imagesCopy ? 'Copy text, annotations and images' : 'Copy text, annotations and image links (open NOTREcode over https to copy images)'

/** The Markdown and the image a message's Copy carries; empty `text` for a message with nothing to copy. */
export const messageCopyPayload = (input: {
  readonly text: string
  readonly files: ReadonlyArray<FileRef>
  readonly quotes: ReadonlyArray<Quote>
}): MessageCopyPayload => {
  const sections = [input.text.trimEnd(), ...input.quotes.map(quoteBlock), ...input.files.map(fileRef)].filter(section => section.trim() !== '')
  const image = input.files.find(file => file.mediaType.startsWith('image/'))
  return {
    text: sections.join('\n\n'),
    imageUri: image?.uri ?? '',
    message: input.files.length === 0 && input.quotes.length === 0 ? '' : CopiedMessages.encode(copiedMessage(input)),
  }
}
