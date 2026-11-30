import { type ElsewherePlace, ElsewhereReport, elsewherePlaces, elsewhereProbed } from '@maocode/runs/contracts'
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
 * read, `runs.elsewhere`: the runs plugin serves it, not the shell that draws the rows. Its answer is the operation's
 * own `ElsewhereReport`, read through `elsewherePlaces` like the web panel reads it.
 */

const ThreadKey = Schema.Struct({ thread: Schema.String })

/** The section a row belongs to, named for the source that answered: a server, a machine, a worker, a thread, a team. */
const sections = {
  server: 'servers',
  machine: 'machines',
  worker: 'workers',
  thread: 'threads',
  team: 'teams',
} satisfies Record<ElsewherePlace['kind'], string>

/** One glyph per state, so a monochrome terminal reads it too: running, idle, not known, cannot be reached. */
const marks = { running: '▶', idle: '○', unknown: '·', unreachable: '✗' } satisfies Record<ElsewherePlace['state'], string>

/** The source's own words when it gave none: a row never claims more than what answered. */
const describe = (row: ElsewherePlace): string => (row.hint === null ? row.detail : `${row.detail} — ${row.hint}`)

const placesOf = (output: Schema.Json) => {
  const report = ScreenSpecs.decode(ElsewhereReport, output)
  return { places: elsewherePlaces(report), probed: elsewhereProbed(report) }
}

const rows = (output: Schema.Json): ReadonlyArray<ScreenRow> => {
  const listed = placesOf(output).places.map(row => ({
    key: row.thread === null ? row.id : `thread:${row.thread}`,
    label: `${marks[row.state]} ${row.label}`,
    detail: describe(row),
    section: sections[row.kind],
    data: row.thread === null ? {} : { thread: row.thread },
  }))
  if (listed.length > 0) return listed
  // Nothing known yet: one row says the press that finds out, and where the sources come from.
  return [
    {
      key: 'empty',
      label: 'Nothing runs elsewhere',
      detail: 'no server, paired machine, fleet worker or shared thread is known here · mao servers list · mao harness peers',
      section: 'nowhere',
      data: {},
    },
  ]
}

/** The same answer in the wide view `p` opens: how many sources answered, how many run, and each one's own words. */
const probeText = (output: Schema.Json): string => {
  const elsewhere = placesOf(output)
  if (elsewhere.places.length === 0) return 'nothing runs elsewhere: no server, paired machine, fleet worker or shared thread answered'
  const running = elsewhere.places.filter(row => row.state === 'running').length
  const counted = `${elsewhere.places.length} ${elsewhere.places.length === 1 ? 'source' : 'sources'} · ${running} running`
  return [`${elsewhere.probed ? 'probed' : 'cached'} · ${counted}`, ...elsewhere.places.map(row => `${marks[row.state]} ${row.label} · ${describe(row)}`)].join(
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
