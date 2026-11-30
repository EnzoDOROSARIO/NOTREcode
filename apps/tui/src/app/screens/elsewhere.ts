import { Schema } from 'effect'
import { type ScreenRow, type ScreenSpec, ScreenSpecs } from './spec.ts'

/**
 * What runs elsewhere (`plans/work/team-space.md`, batch T): `runs.elsewhere` answers from what this installation already
 * holds — the servers in its config, the machines it paired, the fleet's workers, the shared threads it cached, the team
 * feed it last read — so opening the screen costs no network call. `p` is the one press that probes: it asks those peers
 * for their occupied runs, and a peer that stays silent becomes a row that says so with the hint that unblocks it.
 *
 * The rows group by source, because a person looking for a running turn asks "on which machine" before "which thread",
 * and Enter opens the thread a shared-thread row names. The screen is listed only while the connection offers its one
 * read, `runs.elsewhere`: the runs plugin serves it, not the shell that draws the rows.
 */

/** One place something runs: what it is, what it is doing, and how to unblock it when it cannot be asked. */
const ElsewhereRow = Schema.Struct({
  kind: Schema.Literals(['server', 'machine', 'worker', 'thread', 'team']),
  label: Schema.String,
  detail: Schema.String,
  state: Schema.Literals(['running', 'idle', 'unknown', 'unreachable']),
  /** What the person does next: a hint is shown for a row that cannot answer for itself. */
  hint: Schema.optionalKey(Schema.String),
  /** The thread resource a shared-thread row names, which Enter opens; absent on every other kind of row. */
  thread: Schema.optionalKey(Schema.String),
})

const Elsewhere = Schema.Struct({ probed: Schema.Boolean, rows: Schema.Array(ElsewhereRow) })
const ThreadKey = Schema.Struct({ thread: Schema.String })

/** The section a row belongs to, named for the source that answered: a server, a machine, a worker, a thread, a team. */
const sections = {
  server: 'servers',
  machine: 'machines',
  worker: 'workers',
  thread: 'threads',
  team: 'teams',
} satisfies Record<typeof ElsewhereRow.Type.kind, string>

/** One glyph per state, so a monochrome terminal reads it too: running, idle, not known, cannot be reached. */
const marks = { running: '▶', idle: '○', unknown: '·', unreachable: '✗' } satisfies Record<typeof ElsewhereRow.Type.state, string>

/** The source's own words when it gave none: a row never claims more than what answered. */
const describe = (row: typeof ElsewhereRow.Type): string => (row.hint === undefined ? row.detail : `${row.detail} — ${row.hint}`)

const rows = (output: Schema.Json): ReadonlyArray<ScreenRow> => {
  const elsewhere = ScreenSpecs.decode(Elsewhere, output)
  const listed = elsewhere.rows.map(row => ({
    key: row.thread === undefined ? `${row.kind}:${row.label}` : `thread:${row.thread}`,
    label: `${marks[row.state]} ${row.label}`,
    detail: describe(row),
    section: sections[row.kind],
    data: row.thread === undefined ? {} : { thread: row.thread },
  }))
  if (listed.length > 0) return listed
  // Nothing known yet: one row says the press that finds out, and where the sources come from.
  return [
    {
      key: 'empty',
      label: 'Nothing runs elsewhere',
      detail: 'p probes the machines you paired and the servers in your config · mao pairing list · mao servers list',
      section: 'nowhere',
      data: {},
    },
  ]
}

/** The same answer in the wide view `p` opens: how many sources answered, how many run, and each one's own words. */
const probeText = (output: Schema.Json): string => {
  const elsewhere = ScreenSpecs.decode(Elsewhere, output)
  if (elsewhere.rows.length === 0) return 'nothing runs elsewhere: no server, paired machine, fleet worker or shared thread answered'
  const running = elsewhere.rows.filter(row => row.state === 'running').length
  const counted = `${elsewhere.rows.length} ${elsewhere.rows.length === 1 ? 'source' : 'sources'} · ${running} running`
  return [`${elsewhere.probed ? 'probed' : 'cached'} · ${counted}`, ...elsewhere.rows.map(row => `${marks[row.state]} ${row.label} · ${describe(row)}`)].join(
    '\n',
  )
}

/** What runs on this installation's servers, paired machines, fleet and shared threads, with `p` to probe it all. */
export const elsewhereScreen: ScreenSpec = {
  id: 'elsewhere',
  title: 'Elsewhere',
  slash: 'elsewhere',
  load: { operation: 'runs.elsewhere', input: () => ({}) },
  // Only while the connection offers its one read: a screen whose operation nobody serves is a screen that fails on the
  // first frame, and `runs.elsewhere` is served by the runs plugin, not by the shell that draws this.
  when: model => (model.tools ?? []).some(tool => tool.operation === 'runs.elsewhere'),
  rows,
  actions: [
    {
      // The only press that spends time on the network: `runs.elsewhere` with `probe` asked of every source at once.
      key: 'p',
      label: 'Probe',
      operation: 'runs.elsewhere',
      input: () => ({ probe: true }),
      confirm: false,
      after: 'result',
      format: probeText,
    },
  ],
  open: row => (row.key.startsWith('thread:') ? ScreenSpecs.decode(ThreadKey, row.data).thread : null),
}
