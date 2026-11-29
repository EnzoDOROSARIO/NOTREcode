import { type DraftEvent, draftsGet, draftsWatch } from '@maocode/drafts/contracts'
import { Effect, Stream } from 'effect'
import { withCaller } from '../caller.ts'
import { Output, renderElement } from '../output.ts'
import type { RemoteTarget } from '../remote-flags.ts'
import { CliSettings } from '../settings.ts'

const core = { capabilities: [] } as const

/** One line per event: the log position, then what changed. `--json` prints the event, CRDT bytes and all. */
const describeEvent = (event: DraftEvent): string => {
  switch (event._tag) {
    case 'Snapshot':
      return `${event.seq}\tsnapshot\t${event.draft.title}\t${event.draft.characters} characters`
    case 'Updated':
      return `${event.seq}\tupdated\t${event.title}\t${event.text.length} characters`
    case 'Removed':
      return 'removed'
    case 'Cursor':
      // Live carets are ephemeral: print who moved, with no log position and no stored row.
      return `cursor\t${event.participant.id}\t${event.session}\tanchor ${event.anchor ?? '-'}\thead ${event.head ?? '-'}`
  }
}

/** Follows a shared draft: a snapshot, then one line per co-editing edit, resuming from `--after`; `--quiet` hides the human rows, `--json` keeps the events. */
const watch = (options: { readonly draftId: string; readonly after: number | undefined; readonly target: RemoteTarget }) =>
  withCaller(options.target, core, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const settings = yield* CliSettings
      const quietHuman = settings.quiet && !settings.json
      // Failing fast on an unknown id beats a silent stream that waits forever for edits that cannot arrive.
      yield* caller.invoke(draftsGet, { draftId: options.draftId })
      const input: { readonly draftId: string; readonly after?: number } =
        options.after === undefined ? { draftId: options.draftId } : { draftId: options.draftId, after: options.after }
      yield* caller
        .stream(draftsWatch, input)
        .pipe(Stream.runForEach(event => (quietHuman ? Effect.void : renderElement(event, out.line(describeEvent(event))))))
    }),
  )

/** The draft commands, grouped so the module has one export. */
export const drafts = { watch }
