import { defineScenes } from '../../../tooling/ui-scenes/contracts.ts'
import type { TeamComment, TeamFeedProblem, TeamFeedRow, TeamMember, TeamView } from '../src/contracts.ts'

/**
 * The Team panel's scenes (`plugins/team/src/ui/team.ts`): no team yet with the join field, the read in flight, a read
 * that failed, and an owned team — its signed roster with a second admin and a member, three shared threads (one
 * steerable with a run, one somebody watches) and a teammate that did not answer. The comments scene opens the first
 * row's notes, which the agent never reads, on a member's installation.
 *
 * The invite link a minted code draws names the page's own address, which the sandbox serves on an ephemeral port, so no
 * scene presses Invite: `team-ui.effect.test.ts` proves the link and its Copy.
 */

const day = 86_400_000
const now = 1_796_490_000_000
const key = 'z6MkPatKey'
const did = (name: string) => `did:key:z6Mk${name}`
const teamId = `notre://${key}/team/acme`
const threadOf = (id: string) => `notre://${key}/thread/${id}`

const member = (name: string, role: TeamMember['role'], joined: number): TeamMember => ({
  installation: did(name),
  url: `https://${name.toLowerCase()}.acme.dev:7340`,
  participant: name.toLowerCase(),
  name,
  role,
  joinedAt: now - joined * day,
})

const acme: TeamView = {
  signed: {
    roster: {
      team: teamId,
      name: 'acme',
      repoKey: 'github.com/acme/app',
      version: 4,
      members: [{ ...member('Pat', 'admin', 40), installation: `did:key:${key}` }, member('Ada', 'admin', 21), member('Grace', 'member', 3)],
      issuedAt: now - day,
    },
    signature: 'c2lnbmVk',
  },
  verified: true,
  own: true,
  project: '/home/pat/acme/app',
}

const row = (over: Partial<TeamFeedRow> & Pick<TeamFeedRow, 'thread' | 'title' | 'owner'>): TeamFeedRow => ({
  team: teamId,
  project: 'github.com/acme/app',
  level: 'team',
  updatedAt: now - 3_600_000,
  run: null,
  watchers: 0,
  attended: false,
  ...over,
})

const rows: ReadonlyArray<TeamFeedRow> = [
  row({
    thread: threadOf('t-41'),
    title: 'Retry the upload with a queue',
    owner: 'Ada',
    level: 'steerable',
    run: { id: 'run-7', status: 'running' },
    watchers: 2,
    attended: true,
  }),
  row({ thread: threadOf('t-38'), title: 'Speed up the test suite', owner: 'Grace', watchers: 1, attended: true }),
  row({ thread: threadOf('t-35'), title: 'Draft the release notes', owner: 'Ada', updatedAt: now - day }),
]

const unreachable: TeamFeedProblem = {
  member: did('Linus'),
  url: 'https://linus.acme.dev:7340',
  problem: 'peers.ask answered unreachable after 5 s',
  hint: 'Ask Linus to start notrecode, or check the address with notre team list.',
}

const comment = (id: string, author: string, text: string, ago: number): TeamComment => ({
  id,
  thread: threadOf('t-41'),
  author,
  text,
  at: now - ago,
})

const comments = [
  comment('c1', 'grace', 'The retry should back off: the API rate-limits after three calls.', 2 * 3_600_000),
  comment('c2', 'pat', 'Agreed — keep the queue in memory for now, we can persist it later.', 3_600_000),
]

/**
 * The same team as Grace's installation holds it: joined, so no project to share and no roster action, which leaves the
 * first shared row and its notes inside the capture's 800 px.
 */
const joined: TeamView = { ...acme, own: false, project: null }

const list = { operation: 'team.list', reply: { ok: true as const, output: [acme] } }
const feed = { operation: 'team.feed', reply: { ok: true as const, output: { rows, problems: [unreachable], accepted: 0 } } }

export default defineScenes({
  plugin: 'team',
  scenes: [
    {
      id: 'team-empty',
      label: 'No team yet: make one from a terminal, or join with a link',
      state: 'empty',
      viewport: 'desktop',
      fixtures: [{ operation: 'team.list', reply: { ok: true, output: [] } }],
    },
    { id: 'team-loading', label: 'Reading the teams', state: 'loading', viewport: 'desktop', fixtures: [] },
    {
      id: 'team-error',
      label: 'The read failed',
      state: 'error',
      viewport: 'desktop',
      fixtures: [{ operation: 'team.list', reply: { ok: false, error: 'TeamFailure: database is locked — check the SQLite file' } }],
    },
    {
      id: 'team-populated',
      label: 'An owned team: three members, three shared threads and a teammate that did not answer',
      state: 'populated',
      viewport: 'desktop',
      fixtures: [list, feed],
    },
    {
      id: 'team-comments',
      label: 'The notes left on a shared thread, which its agent never reads',
      state: 'populated',
      viewport: 'desktop',
      fixtures: [
        { operation: 'team.list', reply: { ok: true, output: [joined] } },
        { operation: 'team.feed', reply: { ok: true, output: { rows, problems: [], accepted: 0 } } },
        { operation: 'team.comments', reply: { ok: true, output: { comments } } },
      ],
    },
    { id: 'team-phone', label: 'The team on a phone', state: 'phone', viewport: 'phone', fixtures: [list, feed] },
  ],
})
