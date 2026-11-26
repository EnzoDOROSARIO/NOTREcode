import { Effect, Result } from 'effect'
import { Base64 } from 'effect/encoding'
import type { Doc } from 'yjs'
import { DraftInputInvalid, draftMetaName, draftTextName, draftTitleKey } from './contracts.ts'

/**
 * The CRDT layer: a draft is one Yjs document holding its body (a text) and its title (a map). Yjs updates are binary, so
 * the contract carries them base64. Applying an update is idempotent and commutative, which is what makes two editors
 * converge without a merge step here: the plugin stores and replays bytes, and the CRDT decides the order.
 *
 * Yjs evaluates on the first call that needs a document, never when the plugin loads: its cold import costs ~240 ms in a
 * vitest worker, and a runtime that boots drafts without editing one must not pay it (AGENTS.md golden rule 10).
 */

type Yjs = typeof import('yjs')

/**
 * The document operations, synchronous once `DraftDocuments.load` has evaluated Yjs. Kept as one value so a caller loads Yjs once
 * and then works inside a SQLite transaction without yielding: the node driver is synchronous, so an `await` mid
 * transaction lets another fiber's write busy-wait on the lock this transaction holds and both fail after 5 s.
 */
export interface DraftCrdt {
  readonly empty: () => Doc
  readonly of: (options: { readonly text: string; readonly title: string }) => Doc
  readonly state: (doc: Doc) => string
  readonly apply: (doc: Doc, update: string) => Result.Result<void, DraftInputInvalid>
  readonly text: (doc: Doc) => string
  readonly title: (doc: Doc, fallback: string) => string
}

let yjs: Promise<Yjs> | undefined

const moduleOf = (): Promise<Yjs> => (yjs ??= import('yjs'))

const crdtOf = (Y: Yjs): DraftCrdt => ({
  empty: () => new Y.Doc(),
  of: options => {
    const doc = new Y.Doc()
    if (options.text.length > 0) doc.getText(draftTextName).insert(0, options.text)
    doc.getMap(draftMetaName).set(draftTitleKey, options.title)
    return doc
  },
  state: doc => Base64.encode(Y.encodeStateAsUpdate(doc)),
  apply: (doc, update) => {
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
  },
  text: doc => doc.getText(draftTextName).toString(),
  title: (doc, fallback) => {
    const value = doc.getMap(draftMetaName).get(draftTitleKey)
    return typeof value === 'string' && value.trim().length > 0 ? value : fallback
  },
})

/** A title from the first line of the body, for a draft created without one. Pure: it never touches a document. */
const titleFromText = (body: string): string => {
  const firstLine = body.split(/\r?\n/, 1)[0]?.trim() ?? ''
  if (firstLine.length === 0) return 'Shared draft'
  return firstLine.length > 200 ? `${firstLine.slice(0, 199)}…` : firstLine
}

/** The CRDT layer, in one namespace so this module exports a contract rather than a bag of free functions. */
export const DraftDocuments = {
  /**
   * Evaluates Yjs, cached, and returns the document operations. Call it before a SQLite transaction, never inside one:
   * the node driver is synchronous, so an `await` mid transaction lets another fiber's write busy-wait on the lock this
   * transaction holds, and both fail after the 5 s busy timeout.
   */
  load: (): Effect.Effect<DraftCrdt> => Effect.map(Effect.promise(moduleOf), crdtOf),
  /** Whether Yjs has been evaluated. The boot test asserts a runtime that calls no CRDT operation keeps this false. */
  loaded: (): boolean => yjs !== undefined,
  /**
   * Testing seam: forget the cached evaluation so a test observes whether one boot evaluates Yjs. Test files share one
   * module graph (`isolate: false`), so without it the answer only depends on which file the worker ran first; the
   * runtime keeps the module evaluated, so this changes nothing a caller can see.
   */
  forgetLoaded: (): void => {
    yjs = undefined
  },
  /** A title from the first line of the body, for a draft created without one. */
  titleFromText,
} as const
