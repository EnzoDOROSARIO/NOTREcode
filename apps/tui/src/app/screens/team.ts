import { TeamFeed, TeamView, teamFeed, teamList } from '@maocode/team/contracts'
import { Schema } from 'effect'
import { type ScreenRow, type ScreenSpec, ScreenSpecs } from './spec.ts'

/**
 * The team space in the TUI (`plans/team-space.md`, chunk F): `team.list` gives the roster of every team this
 * installation is in, `team.feed` the threads of every teammate it may see (never a private one, never a transcript) and
 * — to an admin — the join requests still waiting for an answer. Two readings, three sections: Tab moves between them,
 * Enter on a feed row opens that thread, `a` allows the picked request and `x` refuses it, and `s` asks the thread's
 * owner for an hour of steering. The `/team` name is on a local install from the first frame (it runs the same plugins
 * as `mao team`, so the screen says how to turn the built-in on), and on a remote connection only while it exposes
 * `team.feed`, so a remote shows no dead screen.
 */

const RowKey = Schema.Struct({ thread: Schema.String })

/** The thread a feed row names, or null on a roster, problem or empty row: only a thread row opens. */
const openOf = (row: ScreenRow): string | null => (row.key.startsWith('thread:') ? ScreenSpecs.decode(RowKey, row.data).thread : null)

/**
 * A join request as the owner answers it in `team.feed`: the request id `team.decide` takes, the installation that
 * asked, what it calls itself and where it answers. The feed carries them beside its threads, because a screen names at
 * most two reads and both are already spoken for (the roster and the feed).
 */
const TeamRequest = Schema.Struct({
  request: Schema.String,
  team: Schema.String,
  installation: Schema.String,
  name: Schema.String,
  url: Schema.String,
  at: Schema.Int,
})

const PendingRequests = Schema.Struct({ requests: Schema.optionalKey(Schema.Array(TeamRequest)) })
const RequestKey = Schema.Struct({ request: Schema.String })

/** How long one "ask to steer" asks for: the owner may grant less, or refuse (`plans/work/team-space.md`, T10). */
const steerMinutes = 60

/** The join requests an admin still has to answer, first because nothing else moves until one is answered. */
const requestRows = (also: Schema.Json): ReadonlyArray<ScreenRow> =>
  (ScreenSpecs.decode(PendingRequests, also).requests ?? []).map(request => ({
    key: `request:${request.request}`,
    label: `? ${request.name} asks to join`,
    detail: `${request.request} · ${request.url} · ${request.installation}`,
    section: 'requests',
    data: { request: request.request },
  }))

/** One row per member of every team: who it is, its role, and where the team's repository lives. */
const rosterRows = (teams: ReadonlyArray<typeof TeamView.Type>): ReadonlyArray<ScreenRow> =>
  teams.flatMap(team =>
    team.signed.roster.members.map(member => ({
      key: `member:${team.signed.roster.team}:${member.installation}`,
      label: `${member.role === 'admin' ? '★' : '·'} ${member.name}`,
      detail: `${member.role} · ${team.signed.roster.repoKey} · ${member.url}`,
      section: 'roster',
      data: {},
    })),
  )

/** One row per visible thread, then one per teammate that did not answer: a feed never hides a problem. */
const feedRows = (feed: typeof TeamFeed.Type): ReadonlyArray<ScreenRow> => [
  ...feed.rows.map(row => ({
    key: `thread:${row.thread}`,
    label: row.title,
    detail: `${row.owner} · ${row.level} · ${row.run === null ? 'idle' : row.run.status}`,
    section: 'feed',
    data: { thread: row.thread },
  })),
  ...feed.problems.map(problem => ({
    key: `problem:${problem.member}`,
    label: `! ${problem.member} did not answer`,
    detail: `${problem.problem} — ${problem.hint}`,
    section: 'feed',
    data: {},
  })),
]

const rows = (output: Schema.Json, also?: Schema.Json): ReadonlyArray<ScreenRow> => {
  const listed = [
    ...(also === undefined ? [] : requestRows(also)),
    ...rosterRows(ScreenSpecs.decode(Schema.Array(TeamView), output)),
    ...(also === undefined ? [] : feedRows(ScreenSpecs.decode(TeamFeed, also))),
  ]
  if (listed.length > 0) return listed
  // No team: one row says the one command that makes one, instead of an empty screen.
  return [{ key: 'empty', label: 'No team yet', detail: 'mao team create <project>', section: 'roster', data: {} }]
}

/** The request a row names: Allow and Refuse act on a pending request, and a row with none says where they are. */
const requestOf = (row: ScreenRow): string => {
  if (!row.key.startsWith('request:')) throw new Error('Allow and Refuse act on a pending request: Tab to the requests section')
  return ScreenSpecs.decode(RequestKey, row.data).request
}

/** The thread a row names: asking to steer is a feed row's verb, and a row that names none says where the feed is. */
const steerThreadOf = (row: ScreenRow): string => {
  const thread = openOf(row)
  if (thread === null) throw new Error('Ask to steer acts on a team thread row: Tab to the feed')
  return thread
}

/** The teams on this installation, their rosters, and the threads of every teammate this one may see. */
export const teamScreen: ScreenSpec = {
  id: 'team',
  title: 'Team',
  slash: 'team',
  load: { operation: teamList.id, input: () => ({}) },
  // The feed needs a team; with none it is skipped rather than failed, and the roster row says what to do.
  also: { operation: teamFeed.id, input: () => ({}), when: primary => Array.isArray(primary) && primary.length > 0 },
  when: model => model.channel === 'local' || (model.tools ?? []).some(tool => tool.operation === teamFeed.id),
  rows,
  actions: [
    // `team.decide` and `team.steer.ask` are the owner's operations (`plans/work/team-space.md`, T7 and T10): the screen
    // names them by id, so the TUI reads them the moment that plugin serves them, exactly as `mao team decide` does.
    {
      key: 'a',
      label: 'Allow',
      operation: 'team.decide',
      input: row => ({ request: requestOf(row), allow: true, confirm: true }),
      confirm: true,
      after: 'reload',
    },
    {
      key: 'x',
      label: 'Refuse',
      operation: 'team.decide',
      input: row => ({ request: requestOf(row), allow: false, confirm: true }),
      confirm: true,
      after: 'reload',
    },
    {
      key: 's',
      label: 'Ask to steer',
      operation: 'team.steer.ask',
      input: row => ({ thread: steerThreadOf(row), minutes: steerMinutes }),
      confirm: true,
      after: 'result',
    },
  ],
  open: openOf,
}
