import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import {
  TeamComment,
  TeamFeedProblem,
  TeamFeedRow,
  TeamMember,
  TeamView,
  teamComment,
  teamComments,
  teamDemote,
  teamFeed,
  teamInvite,
  teamJoin,
  teamList,
  teamPromote,
  teamRemove,
  teamVisibility,
} from '../contracts.ts'
import { PluginUrl } from '@maocode/web-plugin/url'
import { Effect, Layer, Schema, Stream } from 'effect'
import { classes, phoneTargets, settingsNote } from '@maocode/web-plugin/design'
import { panelClasses, panelIcons, PanelParts } from '@maocode/web-plugin/panel'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule } from '@maocode/web-plugin'
import { describeError } from '@maocode/web-plugin/errors'
import { KernelClient } from '@maocode/web-plugin/client'
import { askPerson } from '@maocode/web-plugin/ask-person'
import { PageDialog } from '@maocode/web-plugin/dialog'
import { buttonClasses } from '@maocode/web-plugin/button-classes'
import { copyText } from '@maocode/web-plugin/clipboard'
import { PluginUrlState } from '@maocode/web-plugin/url-state'

/**
 * The Team panel (`plans/04-federation-multiplayer.md`, chunk E): the signed roster with its roles, the threads of every teammate this
 * installation may see (`team.feed`), their comments, the level that shows a thread or its project, and the one invite
 * link a teammate pastes. An installation may hold several teams, so the panel picks one (`p.team.picked`, its own
 * parameter, the choice a link carries); a row says when someone watches it now, and a pasted team link joins one
 * through `team.join`. An Effect UI
 * island (`effect-ui/island.ts`): it reads and writes through `team.*` on the page's connection, opens a feed row's
 * thread through the island's one upward event, and never sees a transcript.
 */

/** The shell's thread panel kind (`layout.ts` `shellKinds.thread`): the panel a feed row opens in. */
const threadKind = 'thread'

/**
 * `mao://<owner key>/team/<uuid>` split in two: the owner's key as the id holds it (no `did:key:` prefix,
 * `federation/resources.ts`) and the team's uuid, which is what an invite link is written from.
 */
const partsOf = (team: string) => {
  const [owner = '', , id = ''] = team.replace(/^mao:\/\//u, '').split('/')
  return { owner: owner.replace(/^did:key:/u, ''), id }
}

/**
 * The owner's did a team id carries: `mao://<owner key>/team/<uuid>` holds the key without its `did:key:` prefix, so
 * the creator's row reads as the owner, not a member.
 */
const ownerOf = (team: string): string => `did:key:${partsOf(team).owner}`

/** The run state of a feed row, in one phrase: what the owner's installation is doing right now. */
const runOf = (row: TeamFeedRow): string => (row.run === null ? 'idle' : `running · ${row.run.status}`)

const levelOf = (level: string): string => (level === 'steerable' ? 'steerable' : 'read-only')

/**
 * A team link as `mao://<owner key>/team/<uuid>?at=<the owner's url>#code=<the invite code>`: where the owner answers and
 * the code that joins it. Anything else answers a hint naming what to paste instead, so a half-copied line never becomes
 * a call that fails on the owner.
 */
const parseLink = (text: string): { readonly url: string; readonly code: string } | { readonly hint: string } => {
  const value = text.trim()
  if (!value.startsWith('mao://')) return { hint: 'A team link starts with `mao://` — paste the whole line your teammate sent, not part of it.' }
  const hash = value.indexOf('#')
  const body = hash === -1 ? value : value.slice(0, hash)
  const query = body.indexOf('?')
  const named = new URLSearchParams(query === -1 ? '' : body.slice(query + 1))
  const url = named.get('at') ?? ''
  const code = (hash === -1 ? null : new URLSearchParams(value.slice(hash + 1)).get('code')) ?? named.get('code') ?? ''
  if (url === '') return { hint: 'That link carries no address: paste the whole line, which ends in `?at=<the owner’s url>`.' }
  if (code === '') return { hint: 'That link carries no invite code: paste the whole line, which ends in `#code=<the code>`.' }
  return { url, code }
}

/**
 * The two parameters this panel owns, declared once (`PluginUrl.declare`, namespaced `p.team.<name>`): the team it shows
 * and the teammate whose rows it keeps. They are the island's own, not the page's, so a Team panel never has to agree
 * with the page — or with another panel — on a page-global name.
 */
export const urlParams = PluginUrl.declare({ picked: Schema.String, owner: Schema.String })

/** What the address bar carries for this panel: the team it shows and the owner whose rows it keeps, `''` for none. */
const urlParamsOf = () => {
  const carried = PluginUrlState.current({ plugin: 'team', params: urlParams })
  return { picked: carried['picked'] ?? '', owner: carried['owner'] ?? '' }
}

/**
 * The address this page is served from (`https://host:7340`), without a path: what a teammate calls this installation at,
 * so an invite link can name it. `''` outside a browser, where there is no page to reach.
 */
const served = (): string => (typeof globalThis.location === 'undefined' ? '' : globalThis.location.origin)

/** Writes the pick: a default is no parameter at all, so a link carries only what a person chose. */
const writeUrl = (values: { readonly picked?: string; readonly owner?: string }): void => PluginUrlState.write({ plugin: 'team', values })

/**
 * The invite link a teammate pastes into "Join with a link": the team's id, the address this installation answers at
 * (`at`) and the single-use code (`#code`). The code alone joined nothing: `team.join` needs the owner's address with it.
 */
const inviteLink = (invited: { readonly team: string; readonly code: string }, served: string): string => {
  const { owner, id } = partsOf(invited.team)
  return `mao://${owner}/team/${id}?at=${served}#code=${invited.code}`
}

const TeamVisibilityLevel = Schema.Literals(['private', 'team', 'steerable'])

const Invite = Schema.Struct({ team: Schema.String, code: Schema.String, expiresAt: Schema.Int })

export const TeamMessage = UiSchema.TaggedEnum({
  Loaded: {
    teams: Schema.Array(TeamView),
    rows: Schema.Array(TeamFeedRow),
    problems: Schema.Array(TeamFeedProblem),
  },
  Invited: { team: Schema.String, code: Schema.String, expiresAt: Schema.Int },
  /** The whole invite link, which is what a teammate pastes: the team, this installation's address and the code. */
  Copied: { link: Schema.String },
  ClickedInvite: { team: Schema.String },
  ClickedCopy: { link: Schema.String },
  ClickedFilter: { owner: Schema.String },
  /** The team the panel shows: several teams per installation, one open at a time (`?team=`). */
  ClickedTeam: { team: Schema.String },
  /** The address bar moved (Back or Forward): the owner and the team it names are the ones shown now. */
  FilteredByUrl: { owner: Schema.String },
  /** The link field holds what was typed into it, unparsed. */
  Linked: { text: Schema.String },
  /** Join was pressed: the link is parsed, and either one hint or one `team.join` follows. */
  Joining: {},
  Joined: { team: Schema.String, name: Schema.String },
  ClickedOpen: { thread: Schema.String },
  ClickedComments: { thread: Schema.String },
  CommentsLoaded: { thread: Schema.String, comments: Schema.Array(TeamComment) },
  Drafted: { text: Schema.String },
  ClickedComment: { thread: Schema.String },
  Commented: { thread: Schema.String },
  ClickedLevel: { team: Schema.String, thread: Schema.NullOr(Schema.String), project: Schema.NullOr(Schema.String), level: TeamVisibilityLevel },
  ClickedRole: { team: Schema.String, member: Schema.String, role: Schema.Literals(['admin', 'member']) },
  ClickedRemove: { team: Schema.String, member: Schema.String, name: Schema.String },
  Cancelled: {},
  Confirmed: { team: Schema.String, member: Schema.String },
  Changed: {},
  Failed: { message: Schema.String },
})

type TeamMessage = typeof TeamMessage.Type

type H = Html.Tags<TeamMessage>

const failed = (error: unknown) => TeamMessage.Failed({ message: describeError(error) })

/** `team.list` for the roster, then `team.feed` for the rows: one read of both, so the panel never shows half a team. */
export class LoadTeam extends Command.Service<LoadTeam>()('team-island/LoadTeam', {
  args: {},
  success: TeamMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        Effect.gen(function* () {
          const teams = yield* client.invoke(teamList, {})
          // No team yet: the feed would refuse (`not-found`), and the panel shows how one is created instead.
          if (teams.length === 0) return TeamMessage.Loaded({ teams: [], rows: [], problems: [] })
          const feed = yield* client.invoke(teamFeed, {})
          return TeamMessage.Loaded({ teams: [...teams], rows: [...feed.rows], problems: [...feed.problems] })
        }).pipe(Effect.match({ onSuccess: loaded => loaded, onFailure: failed }))
    }),
  )
}

/** `team.invite`: a single-use code, shown once, stored hashed on the owner. */
export class InviteCode extends Command.Service<InviteCode>()('team-island/InviteCode', {
  args: { team: Schema.String },
  success: TeamMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ team }: { readonly team: string }) =>
        client
          .invoke(teamInvite, { team })
          .pipe(Effect.match({ onSuccess: invited => TeamMessage.Invited({ team, code: invited.code, expiresAt: invited.expiresAt }), onFailure: failed }))
    }),
  )
}

/** `team.join`: this installation joins the team its link names, and verifies the roster the owner signs back. */
export class JoinWithLink extends Command.Service<JoinWithLink>()('team-island/JoinWithLink', {
  args: { url: Schema.String, code: Schema.String },
  success: TeamMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ url, code }: { readonly url: string; readonly code: string }) =>
        client.invoke(teamJoin, { url, code }).pipe(
          Effect.match({
            onSuccess: roster => TeamMessage.Joined({ team: roster.roster.team, name: roster.roster.name }),
            onFailure: failed,
          }),
        )
    }),
  )
}

/** The invite link onto the clipboard, for pasting in chat: the whole line "Join with a link" accepts. */
export class CopyCode extends Command.Service<CopyCode>()('team-island/CopyCode', {
  args: { link: Schema.String },
  success: TeamMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ link }: { readonly link: string }): Effect.Effect<TeamMessage> =>
      copyText(link).pipe(
        Effect.flatMap(copied =>
          copied
            ? Effect.succeed<TeamMessage>(TeamMessage.Copied({ link }))
            : Effect.succeed<TeamMessage>(TeamMessage.Failed({ message: 'Could not copy the invite link — select it and copy it by hand.' })),
        ),
      ),
    ),
  )
}

/** `team.comments`: the comments the owner stores on one thread, oldest first. */
export class LoadComments extends Command.Service<LoadComments>()('team-island/LoadComments', {
  args: { thread: Schema.String },
  success: TeamMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ thread }: { readonly thread: string }) =>
        client
          .invoke(teamComments, { thread })
          .pipe(Effect.match({ onSuccess: answer => TeamMessage.CommentsLoaded({ thread, comments: [...answer.comments] }), onFailure: failed }))
    }),
  )
}

/** `team.comment`: a comment on the thread's owner, which the agent loop never reads. */
export class Comment extends Command.Service<Comment>()('team-island/Comment', {
  args: { thread: Schema.String, text: Schema.String },
  success: TeamMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ thread, text }: { readonly thread: string; readonly text: string }) =>
        client.invoke(teamComment, { thread, text }).pipe(Effect.match({ onSuccess: () => TeamMessage.Commented({ thread }), onFailure: failed }))
    }),
  )
}

/** `team.visibility`: how much of one project or one thread the team sees; grants reconcile at once. */
export class SetLevel extends Command.Service<SetLevel>()('team-island/SetLevel', {
  args: { team: Schema.String, thread: Schema.optionalKey(Schema.String), project: Schema.optionalKey(Schema.String), level: TeamVisibilityLevel },
  success: TeamMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return (input: { readonly team: string; readonly thread?: string; readonly project?: string; readonly level: 'private' | 'team' | 'steerable' }) => {
        const target = input.thread === undefined ? (input.project === undefined ? undefined : { project: input.project }) : { thread: input.thread }
        if (target === undefined)
          return Effect.succeed<TeamMessage>(
            TeamMessage.Failed({ message: 'Visibility names neither a project nor a thread — set it from the team header or from a row.' }),
          )
        return client
          .invoke(teamVisibility, { team: input.team, level: input.level, ...target })
          .pipe(Effect.match({ onSuccess: () => TeamMessage.Changed(), onFailure: failed }))
      }
    }),
  )
}

/** `team.promote` and `team.demote`: the creator moves one member between admin and member. */
export class SetRole extends Command.Service<SetRole>()('team-island/SetRole', {
  args: { team: Schema.String, member: Schema.String, role: Schema.Literals(['admin', 'member']) },
  success: TeamMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ team, member, role }: { readonly team: string; readonly member: string; readonly role: 'admin' | 'member' }) =>
        (role === 'admin' ? client.invoke(teamPromote, { team, member }) : client.invoke(teamDemote, { team, member })).pipe(
          Effect.match({ onSuccess: () => TeamMessage.Changed(), onFailure: failed }),
        )
    }),
  )
}

/** Remove asks a person first, in the page dialog: the member's grants are revoked at once. */
export class AskRemoveMember extends Command.Service<AskRemoveMember>()('team-island/AskRemoveMember', {
  args: { team: Schema.String, member: Schema.String, name: Schema.String },
  success: TeamMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const dialogs = yield* PageDialog
      return ({ team, member, name }: { readonly team: string; readonly member: string; readonly name: string }) =>
        askPerson<typeof TeamMessage.Type>(dialogs, {
          plugin: 'team',
          title: 'Remove this member?',
          body: `${name}: its grants are revoked at once and it stops seeing this team’s threads.`,
          confirmLabel: 'Remove',
          tone: 'danger',
          yes: TeamMessage.Confirmed({ team, member }),
          no: TeamMessage.Cancelled(),
          busy: message => TeamMessage.Failed({ message }),
        })
    }),
  )
}

/** `team.remove`: drops one member and revokes its grants; the user confirmed first. */
export class RemoveMember extends Command.Service<RemoveMember>()('team-island/RemoveMember', {
  args: { team: Schema.String, member: Schema.String },
  success: TeamMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ team, member }: { readonly team: string; readonly member: string }) =>
        client.invoke(teamRemove, { team, member, confirm: true }).pipe(Effect.match({ onSuccess: () => TeamMessage.Changed(), onFailure: failed }))
    }),
  )
}

const styles = {
  team: css.class({ display: 'flex', flexDirection: 'column', gap: 2 }),
  head: css.class({ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 1.5, flexWrap: 'wrap' }),
  name: css.class({ fontWeight: 'medium', fontSize: 'md', overflowWrap: 'anywhere' }),
  facts: css.class({ color: 'fg-muted', fontSize: 'sm', fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' }),
  list: css.class({ margin: 0, padding: 0, borderWidth: '1px', borderStyle: 'solid', borderColor: 'border', borderRadius: 'lg', listStyle: 'none' }),
  row: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    paddingBlock: 1.25,
    paddingInline: 1.75,
    '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' },
  }),
  actions: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1 }),
  title: css.class({ fontWeight: 'medium', fontSize: 'md', overflowWrap: 'anywhere' }),
  complete: css.class({ color: 'accent', fontSize: 'sm', fontWeight: 'medium' }),
  code: css.class({
    boxSizing: 'border-box',
    width: '100%',
    minHeight: '32px',
    paddingInline: 1.25,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    color: 'fg',
    fontFamily: 'mono',
    fontSize: 'sm',
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '0', borderColor: 'accent' },
    phone: { minHeight: '44px', fontSize: 'base' },
  }),
  comments: css.class({ display: 'flex', flexDirection: 'column', gap: 1 }),
  comment: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25, fontSize: 'sm' }),
  author: css.class({ color: 'fg-muted', fontSize: 'xs' }),
  draft: css.class({
    fontFamily: 'sans',
    fontSize: 'sm',
    width: '100%',
    minHeight: '44px',
    paddingInline: 1,
    paddingBlock: 0.5,
    borderColor: 'border',
    borderRadius: 'sm',
  }),
  /** Who watches a row right now: a dot and a count, never the names. */
  watching: css.class({ display: 'inline-flex', alignItems: 'center', gap: 0.5, color: 'fg-muted', fontSize: 'xs', fontVariantNumeric: 'tabular-nums' }),
  dot: css.class({ display: 'inline-block', width: '8px', height: '8px', borderRadius: 'full', backgroundColor: 'accent', flexShrink: 0 }),
  /** A link line a person pastes or copies: the block wraps on a phone, so the button keeps its own row. */
  paste: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    padding: 2,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    phone: { padding: 1.5 },
  }),
}

const TeamModel = Schema.Struct({
  teams: Schema.Array(TeamView),
  rows: Schema.Array(TeamFeedRow),
  problems: Schema.Array(TeamFeedProblem),
  invite: Schema.NullOr(Invite),
  commentsOf: Schema.String,
  comments: Schema.Array(TeamComment),
  draft: Schema.String,
  /** The owner whose rows are shown (`p.team.owner`); `''` means every teammate. */
  filter: Schema.String,
  /** The team the panel shows (`p.team.picked`); `''` means the first one this installation is in. */
  selected: Schema.String,
  /** What sits in the join field, unparsed. */
  link: Schema.String,
  copied: Schema.String,
  notice: Schema.String,
  error: Schema.String,
  busy: Schema.Boolean,
})

type TeamModel = typeof TeamModel.Type
type TeamRow = typeof TeamFeedRow.Type
type MemberRow = typeof TeamMember.Type

const TeamDef = Html.component({ name: 'Team', model: TeamModel, message: TeamMessage, events: IslandEvents })

/** `2026-12-03 18:02` in UTC: when the invite code stops working. */
const moment = (at: number): string => new Date(at).toISOString().slice(0, 16).replace('T', ' ')

const levelButton = (
  h: H,
  options: {
    readonly team: string
    readonly thread: string | null
    readonly project: string | null
    readonly level: 'private' | 'team' | 'steerable'
    readonly busy: boolean
    readonly label: string
  },
) =>
  Button(h, {
    props: { type: 'button', disabled: options.busy },
    onPress: TeamMessage.ClickedLevel({ team: options.team, level: options.level, thread: options.thread, project: options.project }),
  })
    .attr('data-level', options.level)
    .class(buttonClasses.secondarySm)
    .children(options.label)

/** One member: its role, its address, and the role and removal actions the creator may take on it. */
const memberView = TeamDef.fragment((h, model: TeamModel, team: TeamView, member: MemberRow) => {
  const owner = team.own && member.installation === ownerOf(team.signed.roster.team)
  return h.li
    .key(member.installation)
    .class(styles.row)
    .attr('data-member', member.installation)
    .children(
      h.div
        .class(styles.head)
        .children(h.span.class(styles.name).children(member.name), h.span.class(styles.facts).children(`${member.role}${owner ? ' · owner' : ''}`)),
      h.p.class(styles.facts).children(member.url),
      team.own && !owner
        ? h.div.class(styles.actions).children(
            member.role === 'member'
              ? Button(h, {
                  props: { type: 'button', disabled: model.busy },
                  onPress: TeamMessage.ClickedRole({ team: team.signed.roster.team, member: member.installation, role: 'admin' }),
                })
                  .attr('data-member-action', 'promote')
                  .class(buttonClasses.secondarySm)
                  .children('Make admin')
              : Button(h, {
                  props: { type: 'button', disabled: model.busy },
                  onPress: TeamMessage.ClickedRole({ team: team.signed.roster.team, member: member.installation, role: 'member' }),
                })
                  .attr('data-member-action', 'demote')
                  .class(buttonClasses.secondarySm)
                  .children('Make member'),
            Button(h, {
              props: { type: 'button', disabled: model.busy },
              onPress: TeamMessage.ClickedRemove({ team: team.signed.roster.team, member: member.installation, name: member.name }),
            })
              .attr('data-member-action', 'remove')
              .class(buttonClasses.danger)
              .children('Remove'),
          )
        : [],
    )
})

/** One team: its name and repository key, whether the signature verifies here, its roster, and the code to invite with. */
const teamView = TeamDef.fragment((h, model: TeamModel, team: TeamView) =>
  h.div
    .key(team.signed.roster.team)
    .attr('data-team', team.signed.roster.team)
    .class(styles.team)
    .children(
      h.div
        .class(styles.head)
        .children(
          h.span.class(styles.name).children(team.signed.roster.name),
          h.span.class(styles.facts).children(`${team.signed.roster.repoKey} · v${team.signed.roster.version} · ${team.verified ? 'verified' : 'unverified'}`),
        ),
      h.ul
        .attr('data-team-roster', team.signed.roster.team)
        .class(styles.list)
        .children(...team.signed.roster.members.map(member => memberView(h, model, team, member))),
      team.project === null
        ? []
        : h.div
            .class(styles.actions)
            .children(
              h.span.class(styles.facts).children('Project visibility'),
              levelButton(h, { team: team.signed.roster.team, project: team.project, thread: null, level: 'private', busy: model.busy, label: 'Private' }),
              levelButton(h, { team: team.signed.roster.team, project: team.project, thread: null, level: 'team', busy: model.busy, label: 'Team' }),
              levelButton(h, { team: team.signed.roster.team, project: team.project, thread: null, level: 'steerable', busy: model.busy, label: 'Steerable' }),
            ),
      team.own
        ? h.div.class(styles.actions).children(
            Button(h, { props: { type: 'button', disabled: model.busy }, onPress: TeamMessage.ClickedInvite({ team: team.signed.roster.team }) })
              .attr('data-invite', team.signed.roster.team)
              .class(buttonClasses.primarySm)
              .children('Create invite code'),
          )
        : [],
      model.invite !== null && model.invite.team === team.signed.roster.team
        ? inviteView(h, { link: inviteLink(model.invite, served()), expiresAt: model.invite.expiresAt })
        : [],
    ),
)

/** The thread's comments, its one comment box, and the two levels a thread may carry. */
const commentsView = TeamDef.fragment((h, model: TeamModel, row: TeamRow) =>
  h.div
    .attr('data-comments', row.thread)
    .class(styles.comments)
    .children(
      model.commentsOf === row.thread && model.comments.length === 0
        ? h.p.class(settingsNote).children('No comment yet: a comment stays here, and the agent never reads it.')
        : [],
      ...(model.commentsOf === row.thread ? model.comments : []).map(comment =>
        h.div.key(comment.id).class(styles.comment).children(h.span.class(styles.author).children(comment.author), h.span.children(comment.text)),
      ),
      h.label.class(styles.comment).children(
        'Comment',
        h.textarea
          .attr('aria-label', 'Comment')
          .attr('placeholder', 'Leave a note for the owner')
          .value(model.commentsOf === row.thread ? model.draft : '')
          .on('input', ({ value }) => TeamMessage.Drafted({ text: value }))
          .class(styles.draft),
      ),
      h.div.class(styles.actions).children(
        Button(h, { props: { type: 'button', disabled: model.busy || model.draft.trim() === '' }, onPress: TeamMessage.ClickedComment({ thread: row.thread }) })
          .attr('data-action', 'comment')
          .class(buttonClasses.secondarySm)
          .children('Comment'),
      ),
    ),
)

/** One teammate's thread: who owns it, its title, what the owner runs, its level, and the actions it offers. */
const feedRowView = TeamDef.fragment((h, model: TeamModel, row: TeamRow) =>
  h.li
    .key(row.thread)
    .class(styles.row)
    .attr('data-feed-row', row.thread)
    .children(
      h.div.class(styles.head).children(
        Button(h, { props: { type: 'button' }, onPress: TeamMessage.ClickedOpen({ thread: row.thread }) })
          .attr('data-action', 'open')
          .class(buttonClasses.ghostSm)
          .children(row.title),
        h.span.class(styles.facts).children(`${row.owner} · ${levelOf(row.level)}`),
        ...watchingView(h, row),
      ),
      h.p.class(styles.facts).children(`${row.project} · ${runOf(row)}`),
      h.div.class(styles.actions).children(
        Button(h, { props: { type: 'button' }, onPress: TeamMessage.ClickedComments({ thread: row.thread }) })
          .attr('data-action', 'comments')
          .class(buttonClasses.secondarySm)
          .children(model.commentsOf === row.thread ? 'Hide comments' : 'Comments'),
        h.span.class(styles.facts).children('This thread'),
        levelButton(h, { team: row.team, thread: row.thread, project: null, level: 'private', busy: model.busy, label: 'Private' }),
        levelButton(h, { team: row.team, thread: row.thread, project: null, level: 'team', busy: model.busy, label: 'Team' }),
        levelButton(h, { team: row.team, thread: row.thread, project: null, level: 'steerable', busy: model.busy, label: 'Steerable' }),
      ),
      model.commentsOf === row.thread || model.draft !== '' ? commentsView(h, model, row) : [],
    ),
)

/**
 * Who watches a row right now, counted on the installation that hosts it: a dot and a count, never the names. Nobody
 * watching draws nothing, so a quiet row stays one line.
 */
const watchingView = (h: H, row: TeamRow) =>
  row.watchers === 0
    ? []
    : [
        h.span
          .attr('data-watchers', String(row.watchers))
          .attr('data-attended', row.attended ? 'yes' : 'no')
          .class(styles.watching)
          .children(h.span.class(styles.dot).attr('aria-hidden', 'true'), `${row.watchers} watching`),
      ]

/**
 * The invite as the one line a teammate pastes: the whole link (team, this installation's address and the code) is what
 * "Join with a link" accepts, so the code alone is never what is copied. The address is the page's own, so the hint says
 * which address the teammate will call.
 */
const inviteView = (h: H, invite: { readonly link: string; readonly expiresAt: number }) =>
  h.div
    .attr('data-invite-code', invite.link)
    .class(styles.paste)
    .children(
      h.span.class(styles.facts).children(`Paste it to your teammate before ${moment(invite.expiresAt)}.`),
      h.input.attr('readonly', '').attr('aria-label', 'Invite link').value(invite.link).class(styles.code),
      h.div.class(styles.actions).children(
        Button(h, { props: { type: 'button' }, onPress: TeamMessage.ClickedCopy({ link: invite.link }) })
          .attr('data-action', 'copy-code')
          .class(buttonClasses.secondarySm)
          .children('Copy'),
      ),
      // The address is this page's own: the teammate calls it, so it has to be one they reach.
      h.p.class(settingsNote).children('The link names the address this page answers at: copy it from the address your teammate reaches you at.'),
    )

/** The link a teammate sent, and the one button that joins it: `team.join` answers the roster the owner signed. */
const joinView = (h: H, model: TeamModel) =>
  h.div
    .attr('data-join', '')
    .class(styles.paste)
    .children(
      h.label.class(styles.comment).children(
        h.span.class(panelClasses.sectionTitle).children('Join with a link'),
        h.input
          .attr('aria-label', 'Join with a link')
          .attr('placeholder', 'mao://…/team/…?at=https://…#code=…')
          .attr('type', 'url')
          .value(model.link)
          .on('input', ({ value }) => TeamMessage.Linked({ text: value }))
          .class(styles.code),
      ),
      h.div.class(styles.actions).children(
        Button(h, { props: { type: 'button', disabled: model.busy || model.link.trim() === '' }, onPress: TeamMessage.Joining() })
          .attr('data-action', 'join')
          .class(buttonClasses.primarySm)
          .children('Join'),
      ),
    )

/** The owners the visible rows name, in the order they appear: the author filter's buttons. */
const ownersOf = (rows: ReadonlyArray<TeamRow>): ReadonlyArray<string> => {
  const owners: Array<string> = []
  for (const row of rows) if (!owners.includes(row.owner)) owners.push(row.owner)
  return owners
}

/**
 * The team the panel shows: the one the URL names, else the first this installation is in. A picker implies one team at a
 * time, and a team that is no longer in the list (left elsewhere) falls back to the first rather than an empty panel.
 */
const shownOf = (teams: ReadonlyArray<TeamView>, selected: string): TeamView | undefined =>
  teams.find(candidate => candidate.signed.roster.team === selected) ?? teams[0]

export const TeamNoDeps = TeamDef.make({
  init: $ => {
    const url = urlParamsOf()
    return $.set({
      teams: [],
      rows: [],
      problems: [],
      invite: null,
      commentsOf: '',
      comments: [],
      draft: '',
      filter: url.owner,
      selected: url.picked,
      link: '',
      copied: '',
      notice: '',
      error: '',
      busy: false,
    }).run(LoadTeam.make())
  },
  update: {
    Loaded: ($, { teams, rows, problems }) => $.evolve({ teams, rows, problems, busy: false, error: '' }),
    Invited: ($, { team, code, expiresAt }) =>
      $.evolve({ invite: { team, code, expiresAt }, busy: false, error: '', notice: 'Invite code minted: it works once and is shown here only.' }),
    Copied: ($, { link }) => $.evolve({ copied: link, notice: 'Invite link copied.' }),
    ClickedInvite: ($, { team }) => $.evolve({ busy: true, error: '', notice: '' }).run(InviteCode.make({ team })),
    ClickedCopy: ($, { link }) => $.run(CopyCode.make({ link })),
    ClickedFilter: ($, { owner }) => {
      writeUrl({ owner })
      return $.evolve({ filter: owner })
    },
    FilteredByUrl: ($, { owner }) => {
      const url = urlParamsOf()
      return $.evolve({ filter: owner, selected: url.picked })
    },
    // A team's rows are its own: the owner the previous team was narrowed to is cleared, or the new one looks empty.
    ClickedTeam: ($, { team }) => {
      writeUrl({ picked: team, owner: '' })
      return $.evolve({ selected: team, filter: '' })
    },
    Linked: ($, { text }) => $.evolve({ link: text, error: '' }),
    Joining: $ => {
      const parsed = parseLink($.model.link)
      if ('hint' in parsed) return $.evolve({ error: parsed.hint, notice: '' })
      return $.evolve({ busy: true, error: '', notice: '' }).run(JoinWithLink.make(parsed))
    },
    // A join opens the team it landed in, so the panel shows the roster that just arrived, and the link keeps it. Its
    // rows are its own too: the owner the team before it was narrowed to is cleared, or the new one looks empty.
    Joined: ($, { team, name }) => {
      writeUrl({ picked: team, owner: '' })
      return $.evolve({ busy: false, link: '', selected: team, filter: '', notice: `Joined ${name}.` }).run(LoadTeam.make())
    },
    // The one upward event an island has: the shell opens the row's thread in its own panel.
    ClickedOpen: ($, { thread }) => $.emit(IslandEvents.OpenPanel({ kind: threadKind, params: { threadId: thread } })),
    ClickedComments: ($, { thread }) => {
      if ($.model.commentsOf === thread) return $.evolve({ commentsOf: '', comments: [], draft: '' })
      return $.evolve({ commentsOf: thread, comments: [], draft: '' }).run(LoadComments.make({ thread }))
    },
    CommentsLoaded: ($, { thread, comments }) => ($.model.commentsOf === thread ? $.evolve({ comments }) : $.evolve({})),
    Drafted: ($, { text }) => $.evolve({ draft: text }),
    ClickedComment: ($, { thread }) => {
      const text = $.model.draft.trim()
      if (text === '') return $.evolve({})
      return $.evolve({ busy: true, error: '' }).run(Comment.make({ thread, text }))
    },
    Commented: ($, { thread }) => $.evolve({ busy: false, draft: '', notice: 'Comment left on the owner’s thread.' }).run(LoadComments.make({ thread })),
    ClickedLevel: ($, { team, thread, project, level }) => {
      const scope = thread === null ? (project === null ? undefined : { project }) : { thread }
      if (scope === undefined) return $.evolve({})
      return $.evolve({ busy: true, error: '', notice: '' }).run(SetLevel.make({ team, level, ...scope }))
    },
    ClickedRole: ($, { team, member, role }) => $.evolve({ busy: true, error: '', notice: '' }).run(SetRole.make({ team, member, role })),
    ClickedRemove: ($, { team, member, name }) => $.evolve({ error: '' }).run(AskRemoveMember.make({ team, member, name })),
    Cancelled: $ => $.evolve({}),
    Confirmed: ($, { team, member }) => $.evolve({ busy: true, error: '' }).run(RemoveMember.make({ team, member })),
    Changed: $ => $.evolve({ busy: false, error: '', notice: 'Team updated.' }).run(LoadTeam.make()),
    Failed: ($, { message }) => $.evolve({ busy: false, error: message }),
  },
  subscriptions: () => [
    // Whose rows the feed shows is what a link carries, so Back and Forward are that choice again.
    Subscription.make('teamUrl', PluginUrlState.changes.pipe(Stream.map(() => TeamMessage.FilteredByUrl({ owner: urlParamsOf().owner })))),
  ],
  view: (h, model) => {
    const teams = model.teams
    const shown = shownOf(teams, model.selected)
    const shared = shown === undefined ? model.rows : model.rows.filter(row => row.team === shown.signed.roster.team)
    const rows = model.filter === '' ? shared : shared.filter(row => row.owner === model.filter)
    return h.section
      .attr('id', 'team-panel')
      .attr('data-panel-page', '')
      .attr('aria-busy', String(model.busy))
      .class(classes(panelClasses.page, phoneTargets))
      .children(
        PanelParts.header(h, { title: 'Team', subtitle: 'Who works in this installation and what they share.' }),
        model.error === '' ? h.p.attr('id', 'team-error') : PanelParts.error(h, { message: model.error, id: 'team-error' }),
        model.notice === '' ? null : h.p.attr('id', 'team-notice').attr('role', 'status').class(panelClasses.notice).children(model.notice),
        teams.length === 0
          ? [
              // A joiner has no team yet: the link a teammate sent is the other way in.
              model.error === ''
                ? h.div.attr('id', 'team-empty').children(
                    PanelParts.empty(h, {
                      icon: panelIcons.users,
                      title: 'No team yet',
                      text: 'Make one for a repository with a remote from a terminal with mao team create, then its invite code adds your teammates — or join one with the link a teammate sent.',
                    }),
                  )
                : null,
              joinView(h, model),
            ]
          : [
              // Several teams on one installation: one of them open at a time, and the pick is the link's `?team=`.
              teams.length < 2
                ? null
                : h.div
                    .attr('data-team-picker', '')
                    .attr('role', 'group')
                    .attr('aria-label', 'Teams')
                    .class(panelClasses.segmented)
                    .children(
                      ...teams.map(candidate => {
                        const id = candidate.signed.roster.team
                        const open = candidate === shown
                        return Button(h, { props: { type: 'button' }, onPress: TeamMessage.ClickedTeam({ team: id }) })
                          .attr('data-team-choice', id)
                          .attr('aria-pressed', String(open))
                          .class(panelClasses.segment)
                          .children(candidate.signed.roster.name)
                      }),
                    ),
              shown === undefined ? null : teamView(h, model, shown),
              h.h2.class(panelClasses.sectionTitle).children('Teammates’ threads'),
              shared.length === 0
                ? h.p
                    .attr('data-feed-empty', '')
                    .class(panelClasses.note)
                    .children('No thread shared with the team yet: set one to Team or Steerable below, or in a teammate’s panel.')
                : h.div
                    .attr('role', 'group')
                    .attr('aria-label', 'Owner')
                    .class(panelClasses.segmented)
                    .children(
                      Button(h, { props: { type: 'button' }, onPress: TeamMessage.ClickedFilter({ owner: '' }) })
                        .attr('data-filter', 'everyone')
                        .attr('aria-pressed', String(model.filter === ''))
                        .class(panelClasses.segment)
                        .children('Everyone'),
                      ...ownersOf(shared).map(owner =>
                        Button(h, { props: { type: 'button' }, onPress: TeamMessage.ClickedFilter({ owner }) })
                          .attr('data-filter', owner)
                          .attr('aria-pressed', String(model.filter === owner))
                          .class(panelClasses.segment)
                          .children(owner),
                      ),
                    ),
              model.problems.length === 0
                ? null
                : h.ul
                    .attr('data-feed-problems', '')
                    .class(styles.list)
                    .children(
                      ...model.problems.map(problem =>
                        h.li
                          .key(`${problem.member}:${problem.problem}`)
                          .class(styles.row)
                          .children(
                            h.span.class(styles.name).children(`${problem.member} did not answer`),
                            h.p.class(styles.facts).children(problem.problem),
                            h.p.class(styles.complete).children(problem.hint),
                          ),
                      ),
                    ),
              shared.length === 0
                ? null
                : h.ul
                    .attr('data-feed', '')
                    .class(styles.list)
                    .children(...rows.map(row => feedRowView(h, model, row))),
              shared.length > 0 && rows.length === 0
                ? h.p.attr('data-feed-filtered-empty', '').class(panelClasses.note).children(`Nothing from ${model.filter} right now.`)
                : null,
              joinView(h, model),
            ],
      )
  },
})

/** What the panel tells the shell: the thread a feed row opens, in its own panel. */
export const TeamEvents = IslandEvents

/** Team on Effect UI: its Commands read and write through the page's connection, provided by the island. */
export const Team = TeamNoDeps.pipe(
  Component.provide([
    LoadTeam.layer,
    InviteCode.layer,
    JoinWithLink.layer,
    CopyCode.layer,
    LoadComments.layer,
    Comment.layer,
    SetLevel.layer,
    SetRole.layer,
    RemoveMember.layer,
    AskRemoveMember.layer.pipe(Layer.provide(PageDialog.layer)),
  ]),
)

export default { component: Team, events: TeamEvents, urlParams: urlParams } satisfies IslandModule
