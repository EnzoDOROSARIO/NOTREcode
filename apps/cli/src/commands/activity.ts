import { type ActivityEntry, activityList, type KindReport } from '@maocode/activity/contracts'
import { activityExposureEntries } from '@maocode/activity/exposures'
import { RenderSpec, renderOutput } from '@maocode/mcp/render'
import { Effect, Option, Ref, Schema } from 'effect'
import { type Caller, withCaller } from '../caller.ts'
import { cliErrors } from '../errors.ts'
import { Output, render, renderElement } from '../output.ts'
import type { RemoteTarget } from '../remote-flags.ts'

/**
 * `mao activity`: the one timeline `activity.list` merges, in the exposure's own rendering, with `-f/--follow` adding the
 * entries that appear after the first page. Hand-written for the follow loop only: the flags are the operation's input,
 * the text is the exposure's real render spec (the generated command would print exactly the same lines), and `--json`
 * prints the operation's output.
 *
 * Follow polls the read and keeps a cursor (`at|id` of the newest entry it printed): `activity.list` has no cursor of its
 * own, and re-reading the same window keeps a missed entry from being lost when a kind answers late.
 */

/** What one timeline page holds: the entries and what each configured kind answered. */
type Page = { readonly entries: ReadonlyArray<ActivityEntry>; readonly kinds: ReadonlyArray<KindReport> }

/** Where `-f` resumes: the newest entry it printed, by moment then id, so two entries at one millisecond both print. */
export interface Cursor {
  readonly at: number
  readonly id: string
}

const after = (entry: ActivityEntry, cursor: Cursor): boolean => entry.at > cursor.at || (entry.at === cursor.at && entry.id > cursor.id)

/** The newest entry of a page, or the empty cursor when it has none. */
export const cursorOf = (entries: ReadonlyArray<ActivityEntry>): Cursor =>
  entries.reduce<Cursor>((cursor, entry) => (after(entry, cursor) ? { at: entry.at, id: entry.id } : cursor), { at: 0, id: '' })

/**
 * `mao activity -f`: poll `call` and print only the entries newer than the last one printed. `call` and `emit` are
 * parameters, and their errors and requirements pass through, so a test drives the same loop with `TestClock` and a
 * scripted sequence of pages.
 */
export const followTimeline = <CallError, CallRequirement, EmitError, EmitRequirement>(options: {
  readonly call: Effect.Effect<Page, CallError, CallRequirement>
  readonly emit: (page: Page) => Effect.Effect<void, EmitError, EmitRequirement>
  readonly intervalMs: number
  readonly initial: Cursor
}): Effect.Effect<never, CallError | EmitError, CallRequirement | EmitRequirement> =>
  Effect.gen(function* () {
    const cursor = yield* Ref.make(options.initial)
    return yield* Effect.forever(
      Effect.gen(function* () {
        yield* Effect.sleep(options.intervalMs)
        const page = yield* options.call
        const seen = yield* Ref.get(cursor)
        const fresh = page.entries.filter(entry => after(entry, seen))
        // Nothing new: print nothing, so a quiet installation leaves the terminal quiet.
        if (fresh.length === 0) return
        yield* Ref.set(cursor, cursorOf(fresh))
        // The kinds were reported with the first page; a follow row is an entry, never a repeated kind line.
        yield* options.emit({ entries: fresh, kinds: [] })
      }),
    )
  })

/** The exposure's rendering of `activity.list`, decoded once: one declaration, one text. */
const renderSpec = Schema.decodeUnknownOption(RenderSpec)(
  activityExposureEntries.find(entry => entry._tag === 'Tool' && entry.operation === 'activity.list')?.render ?? {},
)

/** The exposure's own lines for a page: rows on stdout, the dimmed `→` line and the kind reports on stderr. */
const writeLines = (spec: RenderSpec, output: Page) =>
  Effect.gen(function* () {
    const out = yield* Output
    const rendered = renderOutput({ spec, output })
    if (rendered === undefined) return yield* out.line(JSON.stringify(output))
    for (const line of rendered.lines) yield* line.status ? out.status(line.text) : out.line(line.text)
  })

const minimumLevel = (level: string | undefined): 'warn' | 'error' | undefined => (level === 'warn' ? 'warn' : level === 'error' ? 'error' : undefined)

/** An input field present only when the flag names it: the operation takes no explicit `undefined`. */
const optional = <Key extends keyof Schema.Schema.Type<typeof activityList.input>>(
  key: Key,
  value: Schema.Schema.Type<typeof activityList.input>[Key] | undefined,
) => (value === undefined ? {} : { [key]: value })

export interface ActivityOptions {
  /** `30m`, `2h`, `7d`: how far back to look. */
  readonly since?: string | undefined
  /** Only these kinds; every configured one when empty. */
  readonly kinds?: ReadonlyArray<string> | undefined
  /** `warn` drops info, `error` keeps only errors. */
  readonly level?: string | undefined
  readonly thread?: string | undefined
  readonly project?: string | undefined
  readonly limit?: number | undefined
  /** Keep printing the entries that appear after the first page. */
  readonly follow: boolean
  /** How often follow reads the timeline, in milliseconds. */
  readonly intervalMs?: number | undefined
  readonly target: RemoteTarget
}

/** The exposure's render spec, or a failure naming what is missing instead of printing nothing. */
const specOrFail = (spec: Option.Option<RenderSpec>) =>
  Option.isSome(spec)
    ? Effect.succeed(spec.value)
    : cliErrors.failure(
        'activity.list has no text rendering in this build, so `mao activity` cannot print it.',
        'Run `mao activity --json` for the operation output, or `mao tool activity.list` to call it directly.',
        'not_found',
      )

const list = (options: ActivityOptions) =>
  withCaller(options.target, {}, (caller: Caller) =>
    Effect.gen(function* () {
      const spec = yield* specOrFail(renderSpec)
      const input = {
        ...optional('since', options.since),
        ...optional('kinds', options.kinds === undefined || options.kinds.length === 0 ? undefined : [...options.kinds]),
        ...optional('level', minimumLevel(options.level)),
        ...optional('thread', options.thread),
        ...optional('project', options.project),
        ...optional('limit', options.limit),
      }
      const call = caller.invoke(activityList, input).pipe(Effect.map((page): Page => ({ entries: page.entries, kinds: page.kinds })))
      const first = yield* call
      yield* render(first, writeLines(spec, first))
      if (!options.follow) return
      yield* followTimeline({
        call,
        emit: page => renderElement(page, writeLines(spec, page)),
        intervalMs: options.intervalMs ?? 1000,
        initial: cursorOf(first.entries),
      })
    }),
  )

/** The activity command, grouped so the module has one export. */
export const activity = { list }
