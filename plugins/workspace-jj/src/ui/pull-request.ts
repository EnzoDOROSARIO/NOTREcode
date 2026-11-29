import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule, IslandParams, PluginUrl } from '@maocode/web-plugin'
import { buttonClasses } from '@maocode/web-plugin/button-classes'
import { KernelClient } from '@maocode/web-plugin/client'
import { inlineError, phoneTargets, settingsNote, settingsPanel } from '@maocode/web-plugin/design'
import { describeError } from '@maocode/web-plugin/errors'
import { Effect, Option, Schema } from 'effect'
import { PullRequestSummary, threadPullRequestList, threadPullRequestOpen } from '../pull-request-contracts.ts'

/**
 * The Pull request panel (work order N7): one thread workspace's pull request on GitHub — its number, title, state and
 * the link to it — or, with none, the form that opens one, behind a confirmation that says who will see it. An Effect UI
 * island (`effect-ui/island.ts`): the plugin declares the panel kind (`ui-metadata.ts`), and its code loads only when a
 * panel first draws it.
 *
 * Two rules this panel keeps. The token never reaches the page: every read and write is a kernel operation
 * (`thread.pullRequest.list` / `thread.pullRequest.open`), and the token reference stays server-side. And a refusal is
 * never a dead end: when the operation refuses — no token reference configured, a missing token, a dirty workspace, a
 * branch with a pull request already open — the panel draws the refusal's own `hint`, the one command that unblocks it,
 * and offers no Open where opening cannot work.
 *
 * The thread is a parameter (`IslandParams['threadId']`): the panel also declares it as its own URL parameter
 * (`p.pull-request.threadId`), so a link to a thread's pull request panel survives a reload.
 */

/** The refusal shape every `thread.pullRequest.*` refusal has: what happened, and the one next step. */
const Refusal = Schema.Struct({ message: Schema.String, hint: Schema.String })

const refusalOf = (error: unknown) => Schema.decodeUnknownOption(Refusal)(error)

/** Why publishing refused, in the operation's own words: the thread it was about, what happened and the next step. */
const refused = (threadId: string, message: string, hint: string) => PullRequestMessage.Refused({ threadId, message, hint })

/** A failure that is not the operation's own refusal keeps the page's one line for it. */
const failed = (threadId: string, error: unknown) => PullRequestMessage.Failed({ threadId, message: describeError(error) })

export const PullRequestMessage = UiSchema.TaggedEnum({
  Loaded: { threadId: Schema.String, pullRequests: Schema.Array(PullRequestSummary) },
  Refused: { threadId: Schema.String, message: Schema.String, hint: Schema.String },
  Failed: { threadId: Schema.String, message: Schema.String },
  ClickedCompose: {},
  Cancelled: {},
  TypedTitle: { title: Schema.String },
  TypedBody: { body: Schema.String },
  ClickedReview: {},
  ClickedConfirm: {},
  Opened: { pullRequest: PullRequestSummary },
})

/** The thread's pull requests; the panel's `threadId` param is the thread it reads. */
export class LoadPullRequest extends Command.Service<LoadPullRequest>()('pull-request-island/LoadPullRequest', {
  args: {},
  success: PullRequestMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const params = yield* IslandParams
      const threadId = params['threadId'] ?? ''
      return () =>
        threadId === ''
          ? Effect.succeed(PullRequestMessage.Loaded({ threadId: '', pullRequests: [] }))
          : client.invoke(threadPullRequestList, { thread: threadId, state: 'all' }).pipe(
              Effect.match({
                onSuccess: answered => PullRequestMessage.Loaded({ threadId, pullRequests: answered.pullRequests }),
                onFailure: error =>
                  Option.match(refusalOf(error), {
                    onSome: refusal => refused(threadId, refusal.message, refusal.hint),
                    onNone: () => failed(threadId, error),
                  }),
              }),
            )
    }),
  )
}

/** Opens the pull request the person confirmed: the title and body are theirs, and `confirm: true` says so. */
export class OpenPullRequest extends Command.Service<OpenPullRequest>()('pull-request-island/OpenPullRequest', {
  args: { thread: Schema.String, title: Schema.String, body: Schema.String },
  success: PullRequestMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ thread, title, body }: { readonly thread: string; readonly title: string; readonly body: string }) =>
        client.invoke(threadPullRequestOpen, { thread, title, body, confirm: true }).pipe(
          Effect.match({
            onSuccess: (pullRequest: PullRequestSummary) => PullRequestMessage.Opened({ pullRequest }),
            onFailure: error =>
              Option.match(refusalOf(error), {
                onSome: refusal => refused(thread, refusal.message, refusal.hint),
                onNone: () => failed(thread, error),
              }),
          }),
        )
    }),
  )
}

const styles = {
  list: css.class({ margin: 0, padding: 0, borderWidth: '1px', borderStyle: 'solid', borderColor: 'border', borderRadius: 'lg', listStyle: 'none' }),
  row: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    paddingBlock: 1.25,
    paddingInline: 1.75,
    '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' },
  }),
  head: css.class({ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 1.5, flexWrap: 'wrap' }),
  title: css.class({ fontWeight: 'medium', fontSize: 'md', overflowWrap: 'anywhere' }),
  facts: css.class({ color: 'fg-muted', fontSize: 'sm', fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' }),
  actions: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center' }),
  link: css.class({ color: 'fg', fontSize: 'sm', textUnderlineOffset: '2px' }),
  form: css.class({ display: 'flex', flexDirection: 'column', gap: 1.5 }),
  field: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, fontSize: 'sm', color: 'fg-muted' }),
  input: css.class({
    paddingBlock: 0.75,
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg',
    color: 'fg',
    fontSize: 'md',
  }),
  textarea: css.class({
    minHeight: '96px',
    paddingBlock: 0.75,
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg',
    color: 'fg',
    fontSize: 'md',
    fontFamily: 'mono',
  }),
  confirm: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1.5,
    paddingBlock: 1.25,
    paddingInline: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'danger',
    borderRadius: 'md',
  }),
  hint: css.class({ margin: 0, fontFamily: 'mono', fontSize: 'xs', lineHeight: 'code', overflowWrap: 'anywhere' }),
}

const PullRequestModel = Schema.Struct({
  threadId: Schema.String,
  pullRequests: Schema.Array(PullRequestSummary),
  /** Why publishing refused, when it did: the operation's message and the one next step. */
  refusal: Schema.NullOr(Refusal),
  /** The title and body form is showing. */
  composing: Schema.Boolean,
  /** The confirmation is showing: nothing has left the machine yet. */
  confirming: Schema.Boolean,
  title: Schema.String,
  body: Schema.String,
  notice: Schema.String,
  error: Schema.String,
  busy: Schema.Boolean,
})

type PullRequestModel = typeof PullRequestModel.Type

const PullRequestDef = Html.component({ name: 'PullRequest', model: PullRequestModel, message: PullRequestMessage, events: IslandEvents })

/** One pull request as a row: its number and title, its state and the branch, and the way to it on GitHub. */
const rowView = PullRequestDef.fragment((h, pullRequest: PullRequestSummary) =>
  h.li
    .key(String(pullRequest.number))
    .attr('data-pull-request', String(pullRequest.number))
    .class(styles.row)
    .children(
      h.div.class(styles.head).children(
        h.span.attr('data-pull-request-number', '').class(styles.title).children(`#${pullRequest.number}`),
        h.span
          .attr('data-pull-request-state', '')
          .class(styles.facts)
          .children(pullRequest.state === 'open' ? 'Open' : 'Closed'),
      ),
      h.span.attr('data-pull-request-title', '').class(styles.title).children(pullRequest.title),
      h.span.attr('data-pull-request-branch', '').class(styles.facts).children(`${pullRequest.head} → ${pullRequest.base}`),
      h.a
        .attr('data-pull-request-link', '')
        .attr('href', pullRequest.url)
        .attr('target', '_blank')
        .attr('rel', 'noreferrer')
        .class(styles.link)
        .children('See it on GitHub'),
    ),
)

/** The title and body form: what opening one needs, and the confirmation is one step after it. */
const formView = PullRequestDef.fragment((h, model: PullRequestModel) =>
  h.div
    .attr('data-pull-request-form', '')
    .class(styles.form)
    .children(
      h.label.class(styles.field).children(
        'Title',
        h.input
          .attr('id', 'pull-request-title')
          .attr('type', 'text')
          .attr('aria-label', 'Pull request title')
          .attr('placeholder', 'What this change does')
          .class(styles.input)
          .value(model.title)
          .on('input', ({ value }) => PullRequestMessage.TypedTitle({ title: value })),
      ),
      h.label.class(styles.field).children(
        'Body',
        h.textarea
          .attr('id', 'pull-request-body')
          .attr('aria-label', 'Pull request body')
          .attr('rows', '5')
          .class(styles.textarea)
          .value(model.body)
          .on('input', ({ value }) => PullRequestMessage.TypedBody({ body: value })),
      ),
      h.p.class(settingsNote).children('The body is markdown. Nothing leaves this machine until you confirm on the next step.'),
      h.div.class(styles.actions).children(
        Button(h, { props: { type: 'button', disabled: model.busy || model.title.trim() === '' }, onPress: PullRequestMessage.ClickedReview() })
          .attr('data-pull-request-action', 'review')
          .class(buttonClasses.primarySm)
          .children('Continue'),
        Button(h, { props: { type: 'button' }, onPress: PullRequestMessage.Cancelled() })
          .attr('data-pull-request-action', 'cancel')
          .class(buttonClasses.secondarySm)
          .children('Cancel'),
      ),
    ),
)

/** The confirmation says who will see it: a pull request is public to everyone with repository access. */
const confirmView = PullRequestDef.fragment((h, model: PullRequestModel) =>
  h.div
    .attr('data-pull-request-confirm', '')
    .attr('role', 'alertdialog')
    .attr('aria-label', 'Open the pull request')
    .class(styles.confirm)
    .children(
      h.p
        .class(settingsNote)
        .children(
          `Everyone with access to the repository sees this pull request: it carries the branch and its commits, and it cannot be closed or deleted from here.`,
        ),
      h.p.class(styles.facts).children(model.title.trim() === '' ? 'A title is required.' : `Title: ${model.title.trim()}`),
      h.div.class(styles.actions).children(
        Button(h, { props: { type: 'button', disabled: model.busy || model.title.trim() === '' }, onPress: PullRequestMessage.ClickedConfirm() })
          .attr('data-pull-request-action', 'confirm')
          .class(buttonClasses.primarySm)
          .children('Open pull request'),
        Button(h, { props: { type: 'button' }, onPress: PullRequestMessage.Cancelled() })
          .attr('data-pull-request-action', 'cancel')
          .class(buttonClasses.secondarySm)
          .children('Cancel'),
      ),
    ),
)

export const PullRequestNoDeps = PullRequestDef.make({
  init: $ =>
    $.set({
      threadId: '',
      pullRequests: [],
      refusal: null,
      composing: false,
      confirming: false,
      title: '',
      body: '',
      notice: '',
      error: '',
      busy: false,
    }).run(LoadPullRequest.make()),
  update: {
    Loaded: ($, { threadId, pullRequests }) => $.evolve({ threadId, pullRequests, busy: false, error: '', refusal: null }),
    Refused: ($, { threadId, message, hint }) => $.evolve({ threadId, busy: false, confirming: false, error: '', refusal: { message, hint } }),
    Failed: ($, { threadId, message }) => $.evolve({ threadId, busy: false, confirming: false, error: message }),
    ClickedCompose: $ =>
      // One branch, one open pull request: the operation refuses a second, so the panel does not offer the form either.
      $.model.pullRequests.some(pullRequest => pullRequest.state === 'open')
        ? $.evolve({})
        : $.evolve({ composing: true, confirming: false, notice: '', refusal: null, error: '' }),
    Cancelled: $ => $.evolve({ composing: false, confirming: false }),
    TypedTitle: ($, { title }) => $.evolve({ title }),
    TypedBody: ($, { body }) => $.evolve({ body }),
    ClickedReview: $ => $.evolve({ confirming: true }),
    ClickedConfirm: $ => {
      const threadId = $.model.threadId
      const title = $.model.title.trim()
      if (threadId === '' || title === '') return $.evolve({ confirming: false })
      return $.evolve({ busy: true, confirming: false, notice: '', error: '' }).run(OpenPullRequest.make({ thread: threadId, title, body: $.model.body }))
    },
    Opened: ($, { pullRequest }) => {
      const known = $.model.pullRequests
      return $.evolve({
        busy: false,
        composing: false,
        confirming: false,
        title: '',
        body: '',
        refusal: null,
        error: '',
        notice: `Opened pull request #${pullRequest.number} for ${pullRequest.head}: ${pullRequest.title}. Everyone with access to the repository can see it.`,
        pullRequests: known.some(known => known.number === pullRequest.number) ? known : [pullRequest, ...known],
      })
    },
  },
  view: (h, model) => {
    const refusal = model.refusal
    const pullRequests = model.pullRequests
    const open = pullRequests.some(pullRequest => pullRequest.state === 'open')
    return h.section
      .attr('id', 'pull-request-panel')
      .attr('data-pull-request-thread', model.threadId)
      .attr('aria-busy', String(model.busy))
      .class(`${settingsPanel} ${phoneTargets}`)
      .children(
        model.threadId === ''
          ? h.p
              .attr('data-pull-request-no-thread', '')
              .class(settingsNote)
              .children('Open a thread to see its pull request: this panel shows one thread workspace, named by its thread.')
          : [],
        model.error === ''
          ? h.p.attr('id', 'pull-request-error')
          : h.p.attr('id', 'pull-request-error').attr('role', 'alert').class(inlineError).children(model.error),
        refusal === null
          ? []
          : [
              h.p.attr('data-pull-request-refusal', '').attr('role', 'alert').class(settingsNote).children(refusal.message),
              // The one next step, in the operation's own words: a command to copy, never a dead end.
              h.p.attr('data-pull-request-hint', '').class(styles.hint).children(refusal.hint),
            ],
        model.notice === '' ? [] : h.p.attr('data-pull-request-notice', '').attr('role', 'status').class(settingsNote).children(model.notice),
        pullRequests.length === 0
          ? refusal === null && model.threadId !== ''
            ? h.p
                .attr('data-pull-request-empty', '')
                .class(settingsNote)
                .children('No pull request yet: opening one needs a committed, pushed bookmark on a branch of this workspace, a title and a body.')
            : []
          : h.ul
              .attr('data-pull-request-list', '')
              .class(styles.list)
              .children(...pullRequests.map(pullRequest => rowView(h, pullRequest))),
        // Open is offered only where it can work: a token is configured (no refusal), no open pull request exists, and
        // the panel knows its thread.
        refusal === null && model.threadId !== '' && !open && !model.composing
          ? h.div.class(styles.actions).children(
              Button(h, { props: { type: 'button', disabled: model.busy }, onPress: PullRequestMessage.ClickedCompose() })
                .attr('data-pull-request-action', 'open')
                .class(buttonClasses.primarySm)
                .children('Open pull request'),
            )
          : [],
        model.composing ? formView(h, model) : [],
        model.confirming ? confirmView(h, model) : [],
      )
  },
})

/** What the panel tells the shell: nothing yet, so the page's own event vocabulary. */
export const PullRequestEvents = IslandEvents

/** Pull request on Effect UI: its Commands read and write through the page's own connection. */
export const PullRequest = PullRequestNoDeps.pipe(Component.provide([LoadPullRequest.layer, OpenPullRequest.layer]))

export default {
  component: PullRequest,
  events: PullRequestEvents,
  // The thread as this plugin's own URL parameter (`p.pull-request.threadId`): a link to a thread's pull request opens
  // on that thread, and a reload restores it.
  urlParams: PluginUrl.declare({ threadId: Schema.String }),
} satisfies IslandModule
