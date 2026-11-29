import { type ScreenRow, type ScreenSpec, ScreenSpecs } from '@maocode/cli-plugin/tui'
import { TeamFeed, TeamView, teamFeed, teamList } from '../contracts.ts'
import { Schema } from 'effect'

/**
 * The team space in the TUI (`plans/team-space.md`, chunk F): `team.list` gives the roster of every team this
 * installation is in and `team.feed` the threads of every teammate it may see (never a private one, never a transcript).
 * Two readings, two sections, and Enter on a feed row opens that thread. The `/team` name is on a local install from the
 * first frame (it runs the same plugins as `mao team`, so the screen says how to turn the built-in on), and on a remote
 * connection only while it exposes `team.feed`, so a remote shows no dead screen.
 *
 * Answering a join request and asking a teammate for steering are the owner's operations (`plans/work/team-space.md`,
 * T7 and T10, neither built yet): the screen carried keys on `team.decide` and `team.steer.ask` before any plugin served
 * them, so they are gone until those operations exist, and the feed's `requests` field is not read either.
 */

const RowKey = Schema.Struct({ thread: Schema.String })

/** The thread a feed row names, or null on a roster, problem or empty row: only a thread row opens. */
const openOf = (row: ScreenRow): string | null => (row.key.startsWith('thread:') ? ScreenSpecs.decode(RowKey, row.data).thread : null)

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
    ...rosterRows(ScreenSpecs.decode(Schema.Array(TeamView), output)),
    ...(also === undefined ? [] : feedRows(ScreenSpecs.decode(TeamFeed, also))),
  ]
  if (listed.length > 0) return listed
  // No team: one row says the one command that makes one, instead of an empty screen.
  return [{ key: 'empty', label: 'No team yet', detail: 'mao team create <project>', section: 'roster', data: {} }]
}

/** The teams on this installation, their rosters, and the threads of every teammate this one may see. */
const teamScreen: ScreenSpec = {
  id: 'team',
  title: 'Team',
  slash: 'team',
  load: { operation: teamList.id, input: () => ({}) },
  // The feed needs a team; with none it is skipped rather than failed, and the roster row says what to do.
  also: { operation: teamFeed.id, input: () => ({}), when: primary => Array.isArray(primary) && primary.length > 0 },
  when: model => model.channel === 'local' || (model.tools ?? []).some(tool => tool.operation === teamFeed.id),
  rows,
  actions: [],
  open: openOf,
}

export default teamScreen
