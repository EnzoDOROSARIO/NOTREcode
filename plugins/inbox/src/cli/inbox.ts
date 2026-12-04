import { Caller, CliSettings, defineCliCommand, failure, Output, render } from '@maocode/cli-plugin'
import { presentation } from '@maocode/cli-plugin/presentation'
import { Clock, Effect, Schema } from 'effect'
import { type AttentionKind, inboxList, type InboxItem, inboxMarkAllRead, inboxMarkRead } from '../contracts.ts'
import { TextKit } from '@maocode/runtime-contracts/text'

/**
 * The word a row shows for what it is. The glyph and the colour repeat it, so a font without the glyph, a pipe or a
 * `NO_COLOR` terminal loses the styling and keeps the meaning.
 */
const kindWords = {
  needsApproval: 'needs approval',
  failed: 'failed',
  mentioned: 'mentioned',
  finished: 'finished',
  notification: 'notification',
} satisfies Record<AttentionKind, string>

/** What a kind means to the reader, which is exactly what `statusLabel` draws beside it. */
const kindRoles = {
  needsApproval: 'warning',
  failed: 'error',
  mentioned: 'info',
  finished: 'ok',
  notification: 'info',
} satisfies Record<AttentionKind, 'ok' | 'warning' | 'error' | 'info'>

/** A title is one line: an inbox row is a row, whatever a producer put in the text. */
const oneLine = (text: string): string => text.replace(/\s+/gu, ' ').trim()

/** Pads a cell to a terminal column: `string.length` counts a CJK or emoji grapheme as one cell, and it takes two. */
const padTo = (text: string, width: number): string => `${text}${' '.repeat(Math.max(0, width - presentation.cellWidth(text)))}`

/** Cuts prose at a column boundary with `…`, so a long title never pushes the id off the line. */
const cutTo = (text: string, width: number): string => {
  if (presentation.cellWidth(text) <= width) return text
  let out = ''
  for (const grapheme of text) {
    if (presentation.cellWidth(`${out}${grapheme}`) > width - 1) break
    out += grapheme
  }
  return `${out.trimEnd()}…`
}

/** One listed row, before the columns of its section decide how wide each cell is. */
interface Row {
  readonly label: string
  readonly title: string
  readonly age: string
  readonly id: string
  /** The command that acts on this row, when it asks something of the reader (dogfooding F13: a row named no command). */
  readonly action: string | undefined
}

/** The one command a row leads to: answer an approval, inspect a failure, open the review it is about. */
const actionOf = (item: InboxItem): string | undefined => {
  const review = item.source?.kind === 'review' ? item.source.id : item.notification?.subject.kind === 'review' ? item.notification.subject.id : undefined
  if (review !== undefined) return `mao review show ${review}`
  if (item.runId === null) return undefined
  if (item.kind === 'needsApproval') return `mao runs approve ${item.runId}`
  if (item.kind === 'failed') return `mao runs show ${item.runId}`
  return undefined
}

const rowOf = (item: InboxItem, now: number): Row => ({
  label: presentation.statusLabel(kindRoles[item.kind], { word: kindWords[item.kind] }),
  title: oneLine(item.title),
  age: TextKit.age({ now, at: item.updatedAt, style: 'row' }),
  // The whole id, because `inbox.markRead` matches ids exactly: a shortened one is a value the reader cannot paste back.
  id: item.id,
  action: actionOf(item),
})

/**
 * The rows of one section as lines aligned in the cells a terminal has: the title is the only cell that gives way (it is
 * the one that grows), while the status word, the age and the id keep their width, so a column of ids reads as a column.
 * A row that leads to a command says it on the next line, indented under the row it belongs to.
 */
const sectionLines = (rows: ReadonlyArray<Row>, width: number): ReadonlyArray<string> => {
  const labelWidth = Math.max(...rows.map(each => presentation.cellWidth(each.label)))
  const ageWidth = Math.max(...rows.map(each => presentation.cellWidth(each.age)))
  const idWidth = Math.max(...rows.map(each => presentation.cellWidth(each.id)))
  const room = Math.max(readableTitle, width - (presentation.cellWidth(indent) + labelWidth + 3 * presentation.cellWidth(gap) + ageWidth + idWidth))
  return rows.flatMap(each => {
    const line = `${indent}${padTo(each.label, labelWidth)}${gap}${padTo(cutTo(each.title, room), room)}${gap}${padTo(each.age, ageWidth)}${gap}${each.id}`
    return each.action === undefined ? [line] : [line, `${indent}${gap}→ ${each.action}`]
  })
}

/** What every row line starts with, and the blank cells between two columns. */
const indent = '  '
const gap = '  '

/** A title narrowed below this reads as `…` and tells nobody which row it is. */
const readableTitle = 12

/** `mao inbox`: what needs the caller, "needs you" first; `--all` includes read rows. The bare path is why the command is
 * a contribution: a generated `inbox.list` would sit at `mao inbox list`. */
export const list = defineCliCommand({
  args: Schema.Struct({}),
  flags: Schema.Struct({ all: Schema.optionalKey(Schema.Boolean.annotate({ description: 'Include read items.' })) }),
  run: ({ flags }) =>
    Effect.gen(function* () {
      const caller = yield* Caller
      const out = yield* Output
      const settings = yield* CliSettings
      const all = flags.all === true
      const page = yield* caller.invoke(inboxList, { status: all ? 'all' : 'unread' })
      yield* render(
        page,
        Effect.gen(function* () {
          if (page.items.length === 0) {
            // What is empty, and the one command that fills it: a listing with nothing in it never reads as a dead end.
            const empty = all
              ? { subject: 'the inbox is empty', next: { command: '`mao runs list`', why: 'a finished run leaves a row here' } }
              : { subject: 'nothing unread', next: { command: '`mao inbox --all`', why: 'shows the items already read' } }
            yield* Effect.forEach(presentation.emptyState(empty), line => out.line(line), { discard: true })
            return
          }
          const now = yield* Clock.currentTimeMillis
          // `0` is what a pipe and a CI log report: draw those at the width those pages read at.
          const width = settings.width === undefined || settings.width <= 0 ? 80 : settings.width
          const waiting = page.items.filter(item => item.needsYou)
          const information = page.items.filter(item => !item.needsYou)
          // What needs an answer is counted apart from what is only for information, so a quiet inbox does not read as work.
          const needing = waiting.length === 0 ? 'nothing needs you' : `${TextKit.plural({ count: waiting.length, one: 'needs', many: 'need' })} you`
          yield* out.line(`${needing} · ${information.length} for information`)
          for (const section of [
            { heading: 'NEEDS YOU', items: waiting },
            { heading: 'FOR INFORMATION', items: information },
          ]) {
            if (section.items.length === 0) continue
            yield* out.line('')
            yield* out.line(section.heading)
            const rows = section.items.map(item => rowOf(item, now))
            yield* Effect.forEach(sectionLines(rows, width), line => out.line(line), { discard: true })
          }
          // The way on: clear a row, or widen the listing to the ones already read.
          yield* out.line('next: `mao inbox read <id>` marks read · `mao inbox --all` shows read ones')
        }),
      )
    }),
})

/** What the caller named: ids to mark read, or every unread row. Both, or neither, is a usage failure. */
const targets = (ids: ReadonlyArray<string> | undefined, all: boolean) => {
  const [first, ...rest] = ids ?? []
  if (all === (first !== undefined))
    return Effect.fail(
      failure(
        all ? 'pass ids or --all, not both' : 'name the items to mark read',
        'Run `mao inbox read <id…>` with ids from `mao inbox`, or `mao inbox read --all`.',
        'missing_required',
      ),
    )
  if (first === undefined) return Effect.succeed({ kind: 'all' as const })
  const nonEmpty: [string, ...Array<string>] = [first, ...rest]
  return Effect.succeed({ kind: 'ids' as const, ids: nonEmpty })
}

/** The ids a failed read named, kept to one so the message stays a line: the last few are a count, not a wall. */
const namedIds = (ids: ReadonlyArray<string>): string => {
  const [first, ...rest] = ids
  if (first === undefined) return 'nothing'
  return rest.length === 0 ? first : `${first} (and ${rest.length} more)`
}

/** `mao inbox read <id…> | --all`: two operations under one spelling, so it cannot be a generated command either. */
export const read = defineCliCommand({
  args: Schema.Struct({ ids: Schema.optionalKey(Schema.Array(Schema.String.annotate({ description: 'Item ids from `mao inbox`.' }))) }),
  flags: Schema.Struct({ all: Schema.optionalKey(Schema.Boolean.annotate({ description: 'Mark every unread item read.' })) }),
  run: ({ args, flags }) =>
    Effect.gen(function* () {
      const caller = yield* Caller
      const out = yield* Output
      const chosen = yield* targets(args.ids, flags.all === true)
      const result =
        chosen.kind === 'all'
          ? yield* caller.invoke(inboxMarkAllRead, {})
          : yield* (
              caller
                .invokeTyped(inboxMarkRead, { ids: chosen.ids })
                // The operation's own tag is not something a person can act on: name the ids and the command that lists theirs.
                .pipe(
                  Effect.catchTag('InboxItemNotFound', error =>
                    Effect.fail(
                      failure(
                        `no inbox item named ${namedIds(error.ids)}`,
                        'Run `mao inbox --all` for the ids in your inbox; an id from another participant is not yours to read.',
                        'not_found',
                      ),
                    ),
                  ),
                )
            )
      yield* render(result, out.line(`marked ${result.marked} read`))
    }),
})
