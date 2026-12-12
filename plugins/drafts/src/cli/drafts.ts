import { Caller, defineCliCommand, Output, renderElement } from '@notrecode/cli-plugin'
import { Effect, Schema, Stream } from 'effect'
import { type DraftEvent, draftsGet, draftsWatch } from '../contracts.ts'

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

/**
 * Follows a shared draft: a snapshot, then one line per co-editing edit, resuming from `--after`. `renderElement` keeps
 * `--json` as the event itself and hides the human rows under `--quiet`.
 */
const watch = (options: { readonly draftId: string; readonly after: number | undefined }) =>
  Effect.gen(function* () {
    const caller = yield* Caller
    const out = yield* Output
    // Failing fast on an unknown id beats a silent stream that waits forever for edits that cannot arrive.
    yield* caller.invoke(draftsGet, { draftId: options.draftId })
    const input: { readonly draftId: string; readonly after?: number } =
      options.after === undefined ? { draftId: options.draftId } : { draftId: options.draftId, after: options.after }
    yield* caller.stream(draftsWatch, input).pipe(Stream.runForEach(event => renderElement(event, out.line(describeEvent(event)))))
  })

export const draftsWatchCommand = defineCliCommand({
  args: Schema.Struct({ id: Schema.String.annotate({ description: 'Draft id.' }) }),
  flags: Schema.Struct({
    after: Schema.optionalKey(Schema.Int.annotate({ description: 'Resume after this seq (the last `seq` you saw).' })),
  }),
  run: ({ args, flags }) => watch({ draftId: args.id, after: flags.after }),
})
