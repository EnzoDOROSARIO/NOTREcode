import { Result } from 'effect'
import { Base64 } from 'effect/encoding'
import * as Y from 'yjs'
import { DraftInputInvalid, draftMetaName, draftTextName, draftTitleKey } from './contracts.ts'

/**
 * The CRDT layer: a draft is one Yjs document holding its body (a text) and its title (a map). Yjs updates are binary, so
 * the contract carries them base64. Applying an update is idempotent and commutative, which is what makes two editors
 * converge without a merge step here: the plugin stores and replays bytes, and the CRDT decides the order.
 */

/** An empty document. */
const empty = (): Y.Doc => new Y.Doc()

/** A document with the given body and title: the revision-zero state every editor starts from. */
const of = (options: { readonly text: string; readonly title: string }): Y.Doc => {
  const doc = empty()
  if (options.text.length > 0) doc.getText(draftTextName).insert(0, options.text)
  doc.getMap(draftMetaName).set(draftTitleKey, options.title)
  return doc
}

/** The whole document as one update, base64: what a client needs to open it, and what a snapshot stores. */
const state = (doc: Y.Doc): string => Base64.encode(Y.encodeStateAsUpdate(doc))

/** Applies a base64 state or update; malformed bytes are the caller's contract error, not a crash. */
const apply = (doc: Y.Doc, update: string): Result.Result<void, DraftInputInvalid> => {
  const decoded = Base64.decode(update)
  if (Result.isFailure(decoded))
    return Result.fail(
      new DraftInputInvalid({
        message: 'the update is not valid base64',
        hint: 'send the bytes of a Yjs update, base64-encoded: `Base64.encode(update)` where `update` is the argument of `doc.on("update")`, or `Base64.encode(Y.encodeStateAsUpdate(doc))` for a whole document',
      }),
    )
  Y.applyUpdate(doc, decoded.success)
  return Result.succeed(undefined)
}

/** The draft's body. */
const text = (doc: Y.Doc): string => doc.getText(draftTextName).toString()

/** The draft's title, or the fallback when a document predates it. Titles travel as CRDT values, like the body. */
const title = (doc: Y.Doc, fallback: string): string => {
  const value = doc.getMap(draftMetaName).get(draftTitleKey)
  return typeof value === 'string' && value.trim().length > 0 ? value : fallback
}

/** A title from the first line of the body, for a draft created without one. */
const titleFromText = (body: string): string => {
  const firstLine = body.split(/\r?\n/, 1)[0]?.trim() ?? ''
  if (firstLine.length === 0) return 'Shared draft'
  return firstLine.length > 200 ? `${firstLine.slice(0, 199)}…` : firstLine
}

/** The document helpers, in one namespace so this module exports a contract rather than a bag of free functions. */
export const DraftDocuments = { empty, of, state, apply, text, title, titleFromText } as const
