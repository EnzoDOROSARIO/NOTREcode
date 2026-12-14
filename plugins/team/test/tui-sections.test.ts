import { assert, describe, it } from '@effect/vitest'
import { ScreenSpecs } from '@notrecode/cli-plugin/tui'
import { Schema } from 'effect'
import { TeamFeed, TeamView } from '../src/contracts.ts'
import teamScreen from '../src/tui/team.ts'

/**
 * The team space in the TUI: an installation in several teams gets one section per team, on the roster and on the feed,
 * because a flat `roster`/`feed` pair cannot say which team a row belongs to and Tab cannot reach one team.
 * `/team` keeps its two sections, byte for byte, when the installation is in one team (the frames in
 * `plugins/team/test/screen-team.test.ts` are that case).
 */

const threadOf = (owner: string, id: string) => `notre://${owner}/thread/${id}`

const view = (options: { readonly team: string; readonly name: string }): typeof TeamView.Type => ({
  signed: {
    roster: {
      team: `notre://z6Mkowner/team/${options.team}`,
      name: options.name,
      repoKey: 'github.com/acme/app',
      version: 2,
      members: [
        {
          installation: `did:key:z6Mk${options.team}admin`,
          url: 'https://owner.example:7777',
          participant: options.name,
          name: options.name,
          role: 'admin',
          joinedAt: 0,
        },
        {
          installation: `did:key:z6Mk${options.team}member`,
          url: 'https://member.example:7777',
          participant: `${options.name}Member`,
          name: options.name === 'Alpha' ? 'Ada' : 'Grace',
          role: 'member',
          joinedAt: 1,
        },
      ],
      issuedAt: 0,
    },
    signature: 'sig',
  },
  verified: true,
  own: false,
  project: null,
})

const feedRow = (options: { readonly team: string; readonly name: string }): (typeof TeamFeed.Type)['rows'][number] => ({
  team: `notre://z6Mkowner/team/${options.team}`,
  thread: threadOf('z6Mkowner', `t-${options.team}`),
  title: `${options.name} thread`,
  project: 'github.com/acme/app',
  owner: options.name === 'Alpha' ? 'Ada' : 'Grace',
  level: 'team',
  updatedAt: 2,
  run: null,
  watchers: 0,
  attended: false,
})

const feed = (rows: ReadonlyArray<(typeof TeamFeed.Type)['rows'][number]>): typeof TeamFeed.Type => ({
  rows,
  problems: [
    { member: 'did:key:z6Mkgrace', url: 'https://grace.example:7777', problem: 'peers.ask answered unreachable', hint: 'Ask Grace to reopen the app.' },
  ],
  accepted: 0,
})

/** The screen's rows, from the JSON its two operations answer: the same boundary the TUI hands the spec. */
const rowsOf = (teams: ReadonlyArray<typeof TeamView.Type>, feedOutput: typeof TeamFeed.Type) =>
  teamScreen.rows(Schema.encodeSync(Schema.Array(TeamView))(teams), Schema.encodeSync(TeamFeed)(feedOutput))

describe('the team screen sections', () => {
  it('/team gives each team its own roster and feed sections when this installation is in several', () => {
    const alpha = view({ team: 't1', name: 'Alpha' })
    const beta = view({ team: 't2', name: 'Beta' })
    const rows = rowsOf([alpha, beta], feed([feedRow({ team: 't2', name: 'Beta' }), feedRow({ team: 't1', name: 'Alpha' })]))

    assert.deepStrictEqual(ScreenSpecs.sections(rows), ['Alpha · roster', 'Beta · roster', 'Alpha · feed', 'Beta · feed', 'unanswered'])
    // A member row says which team it belongs to, so Tab reaches Beta and the frame names it.
    const grace = rows.find(row => row.label.includes('Grace'))
    assert.strictEqual(grace?.section, 'Beta · roster')
    const ada = rows.find(row => row.label.includes('Ada'))
    assert.strictEqual(ada?.section, 'Alpha · roster')
  })

  it('/team keeps the roster and feed sections of an installation in one team', () => {
    const alpha = view({ team: 't1', name: 'Alpha' })
    const rows = rowsOf([alpha], feed([feedRow({ team: 't1', name: 'Alpha' })]))

    assert.deepStrictEqual(ScreenSpecs.sections(rows), ['roster', 'feed'])
  })
})
