import { type ElsewherePlace, ElsewhereReport, elsewherePlaces, elsewhereProbed } from '@maocode/runs/contracts'
import { Option, Schema } from 'effect'
import { type ScreenRow, type ScreenSpec, ScreenSpecs } from './spec.ts'

/**
 * What runs elsewhere (`plans/04-federation-multiplayer.md`, batch T): `runs.elsewhere` answers from what this installation already
 * holds — the servers in its config, the machines it paired, the fleet's workers, the shared threads it cached, the team
 * feed it last read — so opening the screen costs no network call. `p` is the one press that probes: it asks those peers
 * for their occupied runs, and a peer that stays silent becomes a row that says so with the hint that unblocks it.
 *
 * The rows group by source, because a person looking for a running turn asks "on which machine" before "which thread",
 * and Enter opens the thread a shared-thread row names. The screen is listed only while the connection offers its one
 * read, `runs.elsewhere`: the runs plugin serves it, not the shell that draws the rows. Its answer is the operation's
 * own `ElsewhereReport`, read through `elsewherePlaces` like the web panel reads it.
 *
 * The screen counts answers, not rows. A `null` source is a place nothing checked, so the empty state names the press
 * that asks instead of claiming nothing runs, and a probe's empty list says no peer reported active work. The counts stay
 * apart for the same reason: what this installation knows, what a check answered, what is active, and what explicitly
 * did not answer are four different facts. A cached share, a cached team row and a local worker row are things this
 * installation keeps — labeled as such, never counted as a peer's answer, whatever they say about their own state. A
 * press whose check never ran says the probe is unavailable rather than asking for the same key again.
 */

/** The thread a row opens, when it names one: a row whose data does not decode opens nothing. */
const ThreadKey = Schema.Struct({ thread: Schema.String })
const threadOf = Schema.decodeUnknownOption(ThreadKey)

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

/** The source a place came from, read off the report's own id (`server:`, `run:`, `shared:`, `team:`, …). */
const sourceOf = (row: ElsewherePlace): string => row.id.slice(0, row.id.indexOf(':'))

/** What a check answered about each place it asked, keyed by the row id it is about: absent while nothing was asked. */
type Probes = ElsewhereReport['probes']

/** The check's own answer about one place, when a check covered it: the only evidence that a place answered or did not. */
const probeOf = (row: ElsewherePlace, probes: Probes) => probes?.[row.id]

/**
 * Whether a place is a peer's answer: a check said `running` or `idle` about it, whatever source it came from, and a
 * `run:` row exists only because a check found it running. A worker's own outstanding count and a cached row's reported
 * status are what this installation already holds, so they are listed and never counted as something a peer said.
 */
const answers = (row: ElsewherePlace, probes: Probes): boolean => {
  const probe = probeOf(row, probes)
  if (probe?.state === 'running' || probe?.state === 'idle') return true
  return sourceOf(row) === 'run'
}

/**
 * Whether a place explicitly did not answer: a check that refused, stopped before it answered or could not name a state
 * said so about that one place, and a peer the report lists as unreachable said so itself. A place nothing checked is
 * neither answered nor silent — it is unknown, and the row carries the reason it has one.
 */
const unanswered = (row: ElsewherePlace, probes: Probes): boolean => {
  const probe = probeOf(row, probes)
  if (probe !== undefined) return probe.state !== 'running' && probe.state !== 'idle'
  return row.state === 'unreachable'
}

/** What a row says under its label: the source's words, and the cache a cached row keeps rather than what it answered. */
const detailOf = (row: ElsewherePlace): string => {
  const source = sourceOf(row)
  const cached = source === 'shared' ? 'cached share' : source === 'team' ? 'cached team feed' : null
  return cached === null ? describe(row) : `${describe(row)} · ${cached}`
}

/** What one answer says, in the four counts the rows cannot be summed into by eye. */
interface Reading {
  readonly places: ReadonlyArray<ElsewherePlace>
  readonly probed: boolean
  /** Every place the report names, whatever it said. */
  readonly known: number
  /** The places a check answered `running` or `idle`: a peer's own words, never a cache and never a local count. */
  readonly answered: number
  /** The rows drawn `▶`: what runs right now, wherever the report learned it. */
  readonly active: number
  /** The places that explicitly did not answer: a refusal, a pending check, an unreachable peer. */
  readonly unanswered: number
}

const readingOf = (output: Schema.Json): Reading => {
  const report = ScreenSpecs.decode(ElsewhereReport, output)
  const places = elsewherePlaces(report)
  const probes = report.probes
  return {
    places,
    probed: elsewhereProbed(report),
    known: places.length,
    answered: places.filter(row => answers(row, probes)).length,
    active: places.filter(row => row.state === 'running').length,
    unanswered: places.filter(row => unanswered(row, probes)).length,
  }
}

/**
 * Nothing known here yet: this installation holds no server, machine, worker or cached thread, so the row names the
 * press that asks the peers and where those places would come from. Not the same answer as a probe that found nothing.
 */
const knownNothing: ScreenRow = {
  key: 'empty',
  label: 'No places known here',
  detail: 'press p to ask the peers · mao servers list',
  section: 'nowhere',
  data: {},
}

/** A probe answered and no peer reported active work: an answer about the peers, never a claim about the world. */
const reportedNothing: ScreenRow = {
  key: 'empty',
  label: 'No active work reported',
  detail: 'every peer that answered · p asks again',
  section: 'nowhere',
  data: {},
}

const rows = (output: Schema.Json): ReadonlyArray<ScreenRow> => {
  const reading = readingOf(output)
  const listed = reading.places.map((row): ScreenRow => ({
    // The report's own id: unique per source, so two rows never share a key and the thread a row opens is its data.
    key: row.id,
    label: `${marks[row.state]} ${row.label}`,
    detail: detailOf(row),
    section: sections[row.kind],
    data: row.thread === null ? {} : { thread: row.thread },
  }))
  if (listed.length > 0) return listed
  return [reading.probed ? reportedNothing : knownNothing]
}

/**
 * The press's answer when no check ran: `runs: null` under an explicit `p` is this connection answering from its own
 * cache, so the next step is where the operation is described, never the same key again. The rows it does know keep
 * their own counts, and none of them is drawn as something a peer said.
 */
const unavailable = (places: number, counts: string): string =>
  places === 0
    ? 'probe unavailable · no place known here and no peer asked · mao ops describe runs.elsewhere'
    : `probe unavailable · ${counts} · no peer was asked · mao ops describe runs.elsewhere`

/** The same answer in the wide view `p` opens: the four counts, then each place's own words and its next step. */
const probeText = (output: Schema.Json): string => {
  const reading = readingOf(output)
  const counts = `${reading.known} known · ${reading.answered} answered · ${reading.active} active · ${reading.unanswered} unanswered`
  if (!reading.probed)
    return [unavailable(reading.places.length, counts), ...reading.places.map(row => `${marks[row.state]} ${row.label} · ${detailOf(row)}`)].join('\n')
  if (reading.places.length === 0) return 'probed · no places known here: no active work was reported'
  return [`probed · ${counts}`, ...reading.places.map(row => `${marks[row.state]} ${row.label} · ${detailOf(row)}`)].join('\n')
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
  // Enter opens the thread a row's data names, and nothing on a row that names none (a server, a silent machine).
  open: row => Option.match(threadOf(row.data), { onNone: () => null, onSome: named => named.thread }),
}
