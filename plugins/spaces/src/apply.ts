import { DraftDocuments, type DraftStateMismatch } from '@notrecode/drafts/document'
import { Effect, Option, Result } from 'effect'
import { SpacesStorageFailure } from './contracts.ts'

/**
 * Turns "the page should now hold this text" into one Yjs delta, computed from the draft's stored state and sent through
 * `drafts.update`. The primitive itself is drafts' document backend (`DraftDocuments`, `textDelta`): it is already
 * shared, so a page edit reuses drafts' one Yjs import, text name and base64 application instead of a second copy here.
 * What stays spaces' is the domain: a stale or corrupt body maps to the page recovery steps a person can follow.
 *
 * This wrapper keeps the exports a page write calls, so the Yjs load is drafts' and stays lazy: a boot that only lists a
 * space never evaluates it (AGENTS.md golden rule 10).
 */

/** The document operations a page edit needs, synchronous once the shared loader has evaluated Yjs. */
export interface SpaceCrdt {
  /** The delta that turns `current` into `after`, or none when they are the same text. */
  readonly delta: (input: {
    readonly state: string
    readonly current: string
    readonly after: string
  }) => Result.Result<Option.Option<string>, SpacesStorageFailure>
}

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

/** The page recovery steps for the one thing the shared primitive can report: its text and its state disagreed. */
const domainOf = (error: DraftStateMismatch): SpacesStorageFailure =>
  error.reason === 'stale' ? stale('the body text is not the text of its state') : corrupt()

export const SpaceDocuments = {
  /**
   * Evaluates Yjs, cached, and returns the document operations. Call it before a SQLite transaction, never inside one:
   * the load is drafts', so a page write pays the cold import once for the whole process.
   */
  load: (): Effect.Effect<SpaceCrdt> =>
    Effect.map(DraftDocuments.load(), crdt => ({
      delta: input => Result.mapError(crdt.textDelta(input), domainOf),
    })),
  /** Whether Yjs has been evaluated. The lazy test asserts a boot that only lists spaces keeps this false. */
  loaded: (): boolean => DraftDocuments.loaded(),
  /** Testing seam: forget the cached evaluation so a test observes whether one boot evaluates Yjs. */
  forgetLoaded: (): void => DraftDocuments.forgetLoaded(),
} as const
