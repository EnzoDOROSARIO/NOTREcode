// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator, Story } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import type { TeamComment, TeamFeedProblem, TeamFeedRow, TeamMember, TeamView } from '@maocode/team/contracts'
import { Effect } from 'effect'
import { IslandEvents } from '../src/web/effect-ui/island.ts'
import {
  Comment,
  CopyCode,
  InviteCode,
  LoadComments,
  LoadTeam,
  RemoveMember,
  SetLevel,
  SetRole,
  TeamMessage,
  TeamNoDeps,
} from '../src/web/views/islands/team-component.ts'

/**
 * The Team panel (`plans/team-space.md`, chunk E): the signed roster with its roles, the feed of teammates' visible
 * threads, a comment box that never becomes a thread message, the level of a thread or its project, and the invite code.
 * Fixed data, no server: the scene mounts the real component and answers its Commands itself.
 */

const did = (name: string) => `did:key:z${name}`
const ownerKey = did('owner').slice('did:key:'.length)
const teamId = `mao://${ownerKey}/team/t1`
const thread = `mao://${ownerKey}/thread/t-1`

const member = (name: string, over: Partial<TeamMember> = {}): TeamMember => ({
  installation: did(name),
  url: `https://${name}.example:7777`,
  participant: name,
  name,
  role: 'member',
  joinedAt: 1_700_000_000_000,
  ...over,
})

const team = (
  over: { readonly members?: ReadonlyArray<TeamMember>; readonly own?: boolean; readonly project?: string | null; readonly verified?: boolean } = {},
): TeamView => ({
  signed: {
    roster: {
      team: teamId,
      name: 'acme',
      repoKey: 'github.com/acme/app',
      version: 2,
      members: [...(over.members ?? [member('owner', { installation: did('owner'), participant: 'owner', role: 'admin' }), member('Ada')])],
      issuedAt: 1_700_000_000_000,
    },
    signature: 'sig',
  },
  verified: over.verified ?? true,
  own: over.own ?? true,
  project: over.project === undefined ? '/p/app' : over.project,
})

const row = (over: Partial<TeamFeedRow> = {}): TeamFeedRow => ({
  team: teamId,
  thread,
  title: 'Fix the watcher race',
  project: 'github.com/acme/app',
  owner: 'Ada',
  level: 'team',
  updatedAt: 1_700_000_100_000,
  run: null,
  watchers: 0,
  attended: false,
  ...over,
})

const comment = (id: string, text: string, author = 'Ada'): TeamComment => ({ id, thread, author, text, at: 1_700_000_200_000 })

const problem = (): TeamFeedProblem => ({
  member: did('Grace'),
  url: 'https://grace.example:7777',
  problem: 'peers.ask answered unreachable',
  hint: 'Ask Grace to reopen the app, or remove it from the roster.',
})

const loaded = (
  options: { readonly teams?: ReadonlyArray<TeamView>; readonly rows?: ReadonlyArray<TeamFeedRow>; readonly problems?: ReadonlyArray<TeamFeedProblem> } = {},
) => TeamMessage.Loaded({ teams: [...(options.teams ?? [team()])], rows: [...(options.rows ?? [row()])], problems: [...(options.problems ?? [])] })

const button = (name: string) => HtmlLocator.role('button', { name })
const inRow = (locator: Locator.Locator) => Locator.inside(Locator.attr('data-feed-row', thread), locator)
const inMember = (name: string, locator: Locator.Locator) => Locator.inside(Locator.attr('data-member', did(name)), locator)

describe('Team on Effect UI', () => {
  it.effect('scene: with no team it names the one command that creates one', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(TeamNoDeps, {})
      s.resolve(LoadTeam, TeamMessage.Loaded({ teams: [], rows: [], problems: [] }))
        .expect(Locator.attr('id', 'team-empty'))
        .toExist()
        .expect(Locator.text('mao team create'))
        .toExist()
        .expect(Locator.attr('data-feed-empty'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: a failed read shows why as an alert, and no empty state claims there is no team', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(TeamNoDeps, {})
      s.resolve(LoadTeam, TeamMessage.Failed({ message: 'TeamFailure: team.list is not exposed by this server — add it to server.expose' }))
        .expect(HtmlLocator.role('alert'))
        .toHaveText('TeamFailure: team.list is not exposed by this server — add it to server.expose')
        .expect(Locator.attr('id', 'team-empty'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: the roster names every member and its role, and the owner row carries no role or removal action', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(TeamNoDeps, {})
      s.resolve(LoadTeam, loaded({ rows: [] }))
        .expect(Locator.text('github.com/acme/app · v2 · verified'))
        .toExist()
        .expect(inMember('owner', Locator.text('admin · owner')))
        .toExist()
        .expect(inMember('Ada', Locator.text('member')))
        .toExist()
        .expect(inMember('owner', button('Remove')))
        .toBeAbsent()
        .expect(inMember('Ada', button('Remove')))
        .toExist()
    }),
  )

  it.effect('scene: Make admin runs team.promote for that member, and Make member runs team.demote', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(TeamNoDeps, {})
      s.resolve(LoadTeam, loaded({ rows: [] }))
        .click(inMember('Ada', button('Make admin')))
        .expectExact(SetRole.make({ team: teamId, member: did('Ada'), role: 'admin' }))
        .resolve(SetRole, TeamMessage.Changed())
        .expectExact(LoadTeam)
        .resolve(
          LoadTeam,
          loaded({
            teams: [
              team({ members: [member('owner', { installation: did('owner'), participant: 'owner', role: 'admin' }), member('Ada', { role: 'admin' })] }),
            ],
            rows: [],
          }),
        )
        .expect(inMember('Ada', button('Make member')))
        .toExist()
        .click(inMember('Ada', button('Make member')))
        .expectExact(SetRole.make({ team: teamId, member: did('Ada'), role: 'member' }))
        .resolve(SetRole, TeamMessage.Changed())
        .expectExact(LoadTeam)
        .resolve(LoadTeam, loaded({ rows: [] }))
    }),
  )

  it.effect('scene: Remove asks first, naming the member, then removes with confirm: true', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(TeamNoDeps, {})
      const confirm = (locator: Locator.Locator) => Locator.inside(Locator.attr('data-confirm-remove', did('Ada')), locator)
      s.resolve(LoadTeam, loaded({ rows: [] }))
        .click(inMember('Ada', button('Remove')))
        .expect(Locator.attr('data-confirm-remove', did('Ada')))
        .toExist()
        .expect(Locator.text('Remove Ada? Its grants are revoked at once and it stops seeing this team’s threads.'))
        .toExist()
        // Cancel keeps the member: no call runs.
        .click(confirm(button('Cancel')))
        .expect(Locator.attr('data-confirm-remove', did('Ada')))
        .toBeAbsent()
        .click(inMember('Ada', button('Remove')))
        .click(confirm(Locator.attr('data-action', 'confirm')))
        .expectExact(RemoveMember.make({ team: teamId, member: did('Ada') }))
        .resolve(RemoveMember, TeamMessage.Failed({ message: 'TeamFailure: the last admin cannot be removed — promote another member first' }))
        .expect(HtmlLocator.role('alert'))
        .toHaveText('TeamFailure: the last admin cannot be removed — promote another member first')
    }),
  )

  it.effect('scene: a feed row names its owner, title, level and run state, and opens the thread in its own panel', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(TeamNoDeps, {})
      s.resolve(LoadTeam, loaded({ rows: [row({ level: 'steerable', run: { id: 'r1', status: 'waitingApproval' } })] }))
        .expect(inRow(Locator.text('Ada · steerable')))
        .toExist()
        .expect(inRow(Locator.text('github.com/acme/app · running · waitingApproval')))
        .toExist()
        .click(inRow(button('Fix the watcher race')))
        .emitted(IslandEvents.OpenPanel({ kind: 'thread', params: { threadId: thread } }))
    }),
  )

  it.effect("scene: a level button sets the thread's own level with team.visibility", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(TeamNoDeps, {})
      s.resolve(LoadTeam, loaded())
        .click(inRow(Locator.attr('data-level', 'steerable')))
        .expectExact(SetLevel.make({ team: teamId, thread, level: 'steerable' }))
        .resolve(SetLevel, TeamMessage.Changed())
        .expectExact(LoadTeam)
        .resolve(LoadTeam, loaded())
    }),
  )

  it.effect("scene: the project's level is set from the team header, not from a row", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(TeamNoDeps, {})
      s.resolve(LoadTeam, loaded({ rows: [] }))
        .expect(Locator.inside(Locator.attr('data-team', teamId), Locator.text('Project visibility')))
        .toExist()
        .click(Locator.inside(Locator.attr('data-team', teamId), Locator.attr('data-level', 'team')))
        .expectExact(SetLevel.make({ team: teamId, project: '/p/app', level: 'team' }))
        .resolve(SetLevel, TeamMessage.Changed())
        .expectExact(LoadTeam)
        .resolve(LoadTeam, loaded({ rows: [] }))
    }),
  )

  it.effect('scene: a comment is typed and left with team.comment, then read back from team.comments', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(TeamNoDeps, {})
      s.resolve(LoadTeam, loaded())
        .click(inRow(button('Comments')))
        .expectExact(LoadComments.make({ thread }))
        .resolve(LoadComments, TeamMessage.CommentsLoaded({ thread, comments: [comment('c1', 'The race is in the ready line.')] }))
        .expect(Locator.attr('data-comments', thread))
        .toExist()
        .expect(inRow(Locator.text('The race is in the ready line.')))
        .toExist()
        .type(HtmlLocator.label('Comment'), 'Looks good — ship it')
        .click(inRow(button('Comment')))
        .expectExact(Comment.make({ thread, text: 'Looks good — ship it' }))
        .resolve(Comment, TeamMessage.Commented({ thread }))
        .expectExact(LoadComments.make({ thread }))
        .resolve(
          LoadComments,
          TeamMessage.CommentsLoaded({ thread, comments: [comment('c1', 'The race is in the ready line.'), comment('c2', 'Looks good — ship it')] }),
        )
        .expect(inRow(Locator.text('Looks good — ship it')))
        .toExist()
    }),
  )

  it.effect('scene: the invite code is minted, shown once, and copied', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(TeamNoDeps, {})
      s.resolve(LoadTeam, loaded({ rows: [] }))
        .click(button('Create invite code'))
        .expectExact(InviteCode.make({ team: teamId }))
        .resolve(InviteCode, TeamMessage.Invited({ team: teamId, code: 'mt_abc123', expiresAt: Date.UTC(2026, 11, 3, 17, 2) }))
        .expect(Locator.attr('data-invite-code', 'mt_abc123'))
        .toExist()
        .expect(Locator.text('Paste it to your teammate before 2026-12-03 17:02.'))
        .toExist()
        .click(button('Copy'))
        .expectExact(CopyCode.make({ code: 'mt_abc123' }))
        .resolve(CopyCode, TeamMessage.Copied({ code: 'mt_abc123' }))
        .expect(Locator.attr('id', 'team-notice'))
        .toHaveText('Invite code copied.')
    }),
  )

  it.effect('scene: an unreachable teammate shows its problem and its hint, never a silently short feed', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(TeamNoDeps, {})
      s.resolve(LoadTeam, loaded({ rows: [], problems: [problem()] }))
        .expect(Locator.attr('data-feed-problems'))
        .toExist()
        .expect(Locator.text(`${did('Grace')} did not answer`))
        .toExist()
        .expect(Locator.text('Ask Grace to reopen the app, or remove it from the roster.'))
        .toExist()
    }),
  )

  it.effect('scene: two panels keep their own owner filter, and one filter changes neither the other nor the feed', () =>
    Effect.gen(function* () {
      const ada = row()
      const grace = row({ thread: `mao://${ownerKey}/thread/t-2`, title: 'Port the inbox', owner: 'Grace' })
      const first = yield* HtmlScene.make(TeamNoDeps, {})
      const second = yield* HtmlScene.make(TeamNoDeps, {})
      first
        .resolve(LoadTeam, loaded({ rows: [ada, grace] }))
        .expect(Locator.attr('data-feed-row', ada.thread))
        .toExist()
        .expect(Locator.attr('data-feed-row', grace.thread))
        .toExist()
        .click(button('Ada'))
        .expect(Locator.attr('data-feed-row', ada.thread))
        .toExist()
        .expect(Locator.attr('data-feed-row', grace.thread))
        .toBeAbsent()
      second
        .resolve(LoadTeam, loaded({ rows: [ada, grace] }))
        .expect(Locator.attr('data-feed-row', ada.thread))
        .toExist()
        .expect(Locator.attr('data-feed-row', grace.thread))
        .toExist()
        .expect(Locator.attr('data-feed-filtered-empty'))
        .toBeAbsent()
    }),
  )

  it.effect('story: a pending removal is the Model, and confirming runs the removal once', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(TeamNoDeps, {})
      s.resolve(LoadTeam, loaded({ rows: [] }))
      s.send(TeamMessage.ClickedRemove({ team: teamId, member: did('Ada'), name: 'Ada' }))
      assert.deepStrictEqual(s.model.pending, { team: teamId, member: did('Ada'), name: 'Ada' })
      s.send(TeamMessage.Cancelled())
      assert.strictEqual(s.model.pending, null)
      s.send(TeamMessage.ClickedRemove({ team: teamId, member: did('Ada'), name: 'Ada' }))
      s.send(TeamMessage.Confirmed())
      assert.strictEqual(s.model.pending, null)
      assert.strictEqual(s.model.busy, true)
      s.resolve(RemoveMember, TeamMessage.Failed({ message: 'TeamFailure: no' }))
      assert.strictEqual(s.model.busy, false)
    }),
  )
})
