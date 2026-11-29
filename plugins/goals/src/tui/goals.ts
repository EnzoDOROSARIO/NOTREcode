import { type ScreenRow, type ScreenSpec, ScreenSpecs } from '@maocode/cli-plugin/tui'
import { Schema } from 'effect'

/**
 * The Goals screen (channel-parity, the TUI half of the goal chip): every goal of this installation, across threads, not
 * just the open thread's. `goals.list` is what `mao goals list` prints, so a person in the terminal sees the same rows;
 * each one states its phase, its rounds and why it stopped (`stalled`, `budget`, `round-limit`, `reported`, `user`).
 * `p` and `u` pause and resume the picked goal and re-read the list, Enter opens the thread the goal works on, and `i`
 * shows the goal's own history. Completing stays the human-only command (`/goal complete <evidence>`), as on the web: a
 * screen does not type evidence for a person.
 *
 * A screen reads once and re-reads after each action: the TUI's screen contract has no subscription seam, so the live
 * per-thread `goals.watch` stays where a view can follow it (the web chip), and this screen shows the state `goals.list`
 * answered when it last loaded. Enter is the framework's open-thread key on a screen (`open`), so the history sits on `i`.
 */

/** The fields a row and its detail read; `goals.list` answers the whole goal, and a subset is what the screen shows. */
const Goal = Schema.Struct({
  id: Schema.String,
  threadId: Schema.String,
  objective: Schema.String,
  phase: Schema.Literals(['active', 'paused', 'blocked', 'complete']),
  rounds: Schema.Int,
  maxRounds: Schema.Int,
  idleRounds: Schema.Int,
  blockReports: Schema.Int,
  reason: Schema.NullOr(Schema.Struct({ code: Schema.String, message: Schema.String })),
  evidence: Schema.NullOr(Schema.String),
})

const Event = Schema.Struct({ seq: Schema.Int, kind: Schema.String, by: Schema.String, detail: Schema.String })

/** What `goals.get` answers: the goal of one id, and its history. */
const Shown = Schema.Struct({ goal: Schema.NullOr(Goal), events: Schema.Array(Event) })

/** What Enter opens and every action reads: the goal's own id, and the thread it works on. */
const RowKey = Schema.Struct({ id: Schema.String, threadId: Schema.String })

const idOf = (row: ScreenRow) => ScreenSpecs.decode(RowKey, row.data).id

const threadOf = (row: ScreenRow) => ScreenSpecs.decode(RowKey, row.data).threadId

/** Each phase's one glyph, so a monochrome terminal reads where a goal stands from the row. */
const marks = { active: '●', paused: '◐', blocked: '!', complete: '✓' } as const

/** The thread a goal works on, short enough to fit beside the rest: the goal id names it in the detail view. */
const short = (threadId: string) => threadId.slice(0, 8)

/** Why a goal is not running, in the words the contract's reason codes use (`stalled`, `budget`, `round-limit`…). */
const reasonPhrase = (goal: Schema.Schema.Type<typeof Goal>) => (goal.reason === null ? '' : ` · ${goal.reason.code}`)

/**
 * One row per goal, in the order `goals.list` answered (newest first), under the phase it is in: Tab moves between the
 * phases. Rounds are `${started}/${allowed}`, and a goal that is not running says why in the same line.
 */
const rows = (output: Schema.Json): ReadonlyArray<ScreenRow> =>
  ScreenSpecs.decode(Schema.Array(Goal), output).map(goal => ({
    key: goal.id,
    label: `${marks[goal.phase]} ${goal.objective}`,
    detail: `${goal.phase} · ${goal.rounds}/${goal.maxRounds}${goal.idleRounds === 0 ? '' : ` · ${goal.idleRounds} idle`}${reasonPhrase(goal)} · ${short(goal.threadId)}`,
    section: goal.phase,
    data: { id: goal.id, threadId: goal.threadId },
  }))

/**
 * One goal in full: where it stands, why it stopped with the plugin's own sentence, its evidence, and then every event of
 * its history — what each round did, who paused or resumed it.
 */
const progressText = (output: Schema.Json) => {
  const { goal, events } = ScreenSpecs.decode(Shown, output)
  if (goal === null)
    return 'this goal is gone: it was removed with its thread. `mao goals list` shows the goals that are left, and `mao goals create <thread> --objective "…"` starts one.'
  const head = [
    `${marks[goal.phase]} ${goal.objective}`,
    `${goal.phase} · round ${goal.rounds}/${goal.maxRounds}${goal.idleRounds === 0 ? '' : ` · ${goal.idleRounds} idle`}${goal.blockReports === 0 ? '' : ` · ${goal.blockReports} block report(s)`}`,
    goal.reason === null ? null : `${goal.reason.code}: ${goal.reason.message}`,
    goal.evidence === null ? null : `evidence: ${goal.evidence}`,
    `thread ${goal.threadId}`,
  ].filter(line => line !== null)
  return [...head, '', ...(events.length === 0 ? ['no history yet'] : events.map(event => `${event.kind} · ${event.by} · ${event.detail}`))].join('\n')
}

/** Every goal of the installation: `p`/`u` pause and resume, Enter opens the thread, `i` shows the history. */
const goalsScreen: ScreenSpec = {
  id: 'goals',
  title: 'Goals',
  slash: 'goals',
  load: { operation: 'goals.list', input: () => ({ limit: 100 }) },
  when: model => model.channel === 'local' || (model.tools ?? []).some(tool => tool.operation === 'goals.list'),
  rows,
  open: threadOf,
  actions: [
    {
      key: 'p',
      label: 'Pause',
      operation: 'goals.pause',
      input: row => ({ id: idOf(row) }),
      confirm: false,
      after: 'reload',
    },
    {
      key: 'u',
      label: 'Resume',
      operation: 'goals.resume',
      input: row => ({ id: idOf(row) }),
      confirm: false,
      after: 'reload',
    },
    {
      key: 'i',
      label: 'Progress',
      operation: 'goals.get',
      input: row => ({ id: idOf(row) }),
      confirm: false,
      after: 'result',
      format: progressText,
    },
  ],
}

export default goalsScreen
