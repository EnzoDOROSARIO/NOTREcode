import { type ScreenRow, type ScreenSpec, ScreenSpecs } from '@notrecode/cli-plugin/tui'
import { Schema } from 'effect'

/**
 * The Holds screen (VISION 16.40, the TUI half): why the open thread is kept out of auto-archive. `threads.archiveHolds`
 * is the seam every plugin that owns unfinished work on a thread appends to (an open goal, a failed last turn, a pending
 * question, unlanded revisions), so this screen lists exactly what `notre threads holds` prints and what the sweeper reads
 * before it skips the thread — who holds it, why, and the one step that releases it. Read-only: nothing here archives,
 * answers or lands anything, because each of those is the owning plugin's own command.
 *
 * One row per hold. A hold carries no instant of its own (the contract is `by`, `reason`, `hint`), so the frame says who
 * holds the thread and why, and the reason names the run, goal or question that started it: `notre runs inspect` on that id
 * gives the time. With no thread open the one row names the command that opens one; with no hold, the row and the Enter
 * read say that no plugin reports an archive hold, which is what this seam answered and nothing more: the sweep beside it
 * also weighs queued messages, the thread's `threads.autoArchive` setting and live runs, so an empty answer here is never
 * a promise that the thread will be archived.
 */

/** The fields a row reads; `threads.archiveHolds` answers exactly these three. */
const Hold = Schema.Struct({ by: Schema.String, reason: Schema.String, hint: Schema.String })

const Holds = Schema.Struct({ holds: Schema.Array(Hold) })

type Hold = Schema.Schema.Type<typeof Hold>

/** The thread id the screen asks for while no thread is open: a uuid-shaped id cannot collide with it. */
const noThread = 'no-thread'

/** What a row's keys read: the thread this answer is about (`null` when none was open) and the plugin that holds it. */
const RowKey = Schema.Struct({ thread: Schema.NullOr(Schema.String), by: Schema.String })

const keyOf = (row: ScreenRow) => ScreenSpecs.decode(RowKey, row.data)

/** How one hold reads: the plugin first, then the reason and the step that releases it. */
const detailOf = (hold: Hold) => `${hold.reason} → ${hold.hint}`

/** Every hold on the thread in full: the plugin, its reason, and the step that releases it, one block each. */
const holdsText = (output: Schema.Json): string => {
  const { holds } = ScreenSpecs.decode(Holds, output)
  if (holds.length === 0) return 'no plugin reports an archive hold: the sweep weighs queued messages, threads.autoArchive and live runs on its own'
  return holds.map(hold => `${hold.by}: ${hold.reason}\n→ ${hold.hint}`).join('\n\n')
}

/**
 * The screen with its own state: the thread the answer on screen was read for. `threads.archiveHolds` answers holds,
 * never the thread they belong to, so the load records on the screen it was asked in which thread it was asked about —
 * two views read for different threads therefore never stamp each other's rows. Every open and reload passes the
 * current thread through `load.input`.
 */
const makeHoldsScreen = (): ScreenSpec => {
  let readFor: string | null = null

  const rows = (output: Schema.Json): ReadonlyArray<ScreenRow> => {
    const { holds } = ScreenSpecs.decode(Holds, output)
    // No thread open: one row names the command that opens one, instead of a list of holds about nothing.
    if (readFor === null)
      return [
        {
          key: noThread,
          label: 'No thread open',
          detail: 'open one with notre threads list, then /holds says what keeps it',
          data: { thread: null, by: noThread },
        },
      ]
    // No plugin holds it: one row reports exactly that checked fact, and names what the sweep weighs without asking.
    if (holds.length === 0)
      return [
        {
          key: 'nothing',
          label: 'No plugin reports an archive hold',
          detail: 'the sweep weighs queued messages, threads.autoArchive and live runs on its own',
          data: { thread: readFor, by: 'nothing' },
        },
      ]
    return holds.map((hold, index) => ({
      key: `${hold.by}-${String(index + 1)}`,
      label: `▮ ${hold.by}`,
      detail: detailOf(hold),
      data: { thread: readFor, by: hold.by },
    }))
  }

  /** Why the open thread must not be archived yet: Enter reads each hold in full, and no key changes the thread. */
  return {
    id: 'holds',
    title: 'Holds',
    slash: 'holds',
    load: {
      operation: 'threads.archiveHolds',
      input: context => {
        readFor = context.thread
        return { thread: context.thread ?? noThread }
      },
    },
    when: model => model.channel === 'local' || (model.tools ?? []).some(tool => tool.operation === 'threads.archiveHolds'),
    rows,
    actions: [
      {
        key: 'return',
        label: 'Read',
        operation: 'threads.archiveHolds',
        input: row => {
          const { thread } = keyOf(row)
          if (thread === null) throw new Error('no thread is open: open one with `notre threads list`, then /holds says what keeps it')
          return { thread }
        },
        confirm: false,
        after: 'result',
        format: holdsText,
      },
    ],
  }
}

export default makeHoldsScreen()
