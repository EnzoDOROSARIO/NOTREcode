import { type DraftEvent, draftsGet, draftsWatch } from '@maocode/drafts/contracts'
import { Effect, Stream } from 'effect'
import { withCaller } from '../caller.ts'
import { Output, renderElement } from '../output.ts'
import type { RemoteTarget } from '../remote-flags.ts'
import { CliSettings } from '../settings.ts'

const core = { capabilities: [] } as const

/**
 * One line per event: the log position, then what changed. Fields are separated by ` · ` rather than a tab, so the line
 * reads the same in a terminal, a pipe and the web console, and every value keeps the room it needs (a title is not
 * padded into a column the reader has to realign). `--json` prints the event, CRDT bytes and all.
 */
const describeEvent = (event: DraftEvent): string => {
  switch (event._tag) {
    case 'Snapshot':
      return `${event.seq} · snapshot · ${event.draft.title} · ${event.draft.characters} characters`
    case 'Updated':
      return `${event.seq} · updated · ${event.title} · ${event.text.length} characters`
    case 'Removed':
      return `${event.draftId} · removed · the draft is gone`
    case 'Cursor':
      // Live carets are ephemeral: print who moved, with no log position and no stored row.
      return `${event.participant.id} · caret in ${event.session} · anchor ${event.anchor ?? '-'} · head ${event.head ?? '-'}`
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
