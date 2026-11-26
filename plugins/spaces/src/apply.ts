import { draftTextName } from '@maocode/drafts/contracts'
import { textDiff } from '@maocode/drafts/text-diff'
import { Effect, Option, Result } from 'effect'
import { Base64 } from 'effect/encoding'
import type { Doc } from 'yjs'
import { SpacesStorageFailure } from './contracts.ts'

/**
 * Turns "the page should now hold this text" into one Yjs delta, computed from the draft's stored state and sent through
 * `drafts.update`. It sends a minimal diff (`textDiff`), never a replace-all: a person typing elsewhere in the page keeps
 * their position and their words, and the CRDT merges the two.
 *
 * Yjs evaluates on the first edit, never when the plugin loads: its cold import costs ~240 ms in a vitest worker, and a
 * boot that only lists a space must not pay it (AGENTS.md golden rule 10). Same loader shape as drafts' `DraftDocuments`.
 */

type Yjs = typeof import('yjs')

/** The document operations, synchronous once `SpaceDocuments.load` has evaluated Yjs. */
export interface SpaceCrdt {
  /** The delta that turns `current` into `after`, or none when they are the same text. */
  readonly delta: (input: {
    readonly state: string
    readonly current: string
    readonly after: string
  }) => Result.Result<Option.Option<string>, SpacesStorageFailure>
}

let yjs: Promise<Yjs> | undefined

const moduleOf = (): Promise<Yjs> => (yjs ??= import('yjs'))

const stale = (message: string) =>
  new SpacesStorageFailure({
    message,
    hint: 'read the page again with spaces.page.read; the body state and its text disagreed, so the edit was not sent',
  })

const corrupt = () =>
  new SpacesStorageFailure({
    message: 'the stored page body is not valid CRDT data',
    hint: 'read the page with spaces.page.read; if it stays unreadable, restore an older revision with spaces.page.history and spaces.page.restore',
  })

const crdtOf = (Y: Yjs): SpaceCrdt => ({
  delta: input => {
    if (input.current === input.after) return Result.succeed(Option.none())
    const decoded = Base64.decode(input.state)
    if (Result.isFailure(decoded)) return Result.fail(corrupt())
    const doc: Doc = new Y.Doc()
    const updates: Array<Uint8Array> = []
    doc.on('update', (update: Uint8Array) => updates.push(update))
    try {
      Y.applyUpdate(doc, decoded.success)
      const text = doc.getText(draftTextName)
      if (text.toString() !== input.current) return Result.fail(stale(`the body text is not the text of its state`))
      const diff = textDiff(input.current, input.after)
      doc.transact(() => {
        if (diff.remove > 0) text.delete(diff.index, diff.remove)
        if (diff.insert.length > 0) text.insert(diff.index, diff.insert)
      })
      if (updates.length === 0) return Result.succeed(Option.none())
      return Result.succeed(Option.some(Base64.encode(Y.mergeUpdates(updates))))
    } finally {
      doc.destroy()
    }
  },
})

export const SpaceDocuments = {
  /** Evaluates Yjs, cached, and returns the document operations. Call it before a SQLite transaction, never inside one. */
  load: (): Effect.Effect<SpaceCrdt> => Effect.map(Effect.promise(moduleOf), crdtOf),
  /** Whether Yjs has been evaluated. The lazy test asserts a boot that only lists spaces keeps this false. */
  loaded: (): boolean => yjs !== undefined,
  /** Testing seam: forget the cached evaluation so a test observes whether one boot evaluates Yjs. */
  forgetLoaded: (): void => {
    yjs = undefined
  },
} as const
