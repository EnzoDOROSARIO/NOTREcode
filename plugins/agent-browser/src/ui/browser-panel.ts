import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@maocode/design/css'
import { IslandEvents, IslandParams, type IslandModule } from '@maocode/web-plugin'
import { buttonClasses } from '@maocode/web-plugin/button-classes'
import { KernelClient } from '@maocode/web-plugin/client'
import { inlineError, settingsNote, settingsPanel } from '@maocode/web-plugin/design'
import { describeError } from '@maocode/web-plugin/errors'
import { Effect, Schema } from 'effect'
import { browserClose, browserScreenshot, browserSnapshot } from '../contracts.ts'

/**
 * The thread browser panel (work order Q33): the browser an agent drives for UI work, drawn beside the thread it
 * belongs to. `browser.snapshot` names the URL and the title the page is on, `browser.screenshot` gives the frame as a
 * PNG, so the panel shows what the agent is looking at instead of asking anyone to trust a tool row, and the panel says
 * which thread it is showing (its own panel params, so two threads are two panels).
 *
 * One frame per read, never a timer: a screenshot is a browser round-trip, so the panel captures once when it is drawn,
 * once per Refresh, and once when a person gives the browser back. A CDP screencast is the honest always-live transport
 * and is recorded as the next step in `plugins/agent-browser/README.md` (chunk 2); this panel does not pretend to it.
 *
 * The hand-off is what a person does with a view-only panel: Take over stops the captures, names the URL to open and
 * lets them drive the page themselves; Give it back returns the input to the agent and captures the state it inherits.
 * Closing is the one write that leaves nothing behind: `browser.close` ends the Chromium and removes the profile, which
 * is what archiving or purging the thread does too, so the panel closes with its thread and says so.
 *
 * An Effect UI island (`apps/web/src/web/effect-ui/island.ts`): the shell gives it a palette row and a panel kind from
 * `ui-metadata.ts`, and every read and write goes through the page's own connection, where the kernel checks it.
 */

/** One read of the page: the URL and title `browser.snapshot` answers, and the base64 PNG `browser.screenshot` does. */
const frameOf = (client: KernelClient['Service']) => (threadId: string) =>
  Effect.gen(function* () {
    const page = yield* client.invoke(browserSnapshot, { threadId })
    const shot = yield* client.invoke(browserScreenshot, { threadId })
    return { threadId, url: page.url, title: page.title, shot: shot.base64, capturedAt: Date.now() }
  })

export const BrowserPanelMessage = UiSchema.TaggedEnum({
  Loaded: { threadId: Schema.String, url: Schema.String, title: Schema.String, shot: Schema.String, capturedAt: Schema.Int },
  Captured: { url: Schema.String, title: Schema.String, shot: Schema.String, capturedAt: Schema.Int },
  /** `browser.close` answered: the Chromium is gone and its profile removed. */
  Closed: {},
  /** The panel was mounted with no thread: a panel beside a thread is the only thing it can show. */
  Unattached: {},
  Failed: { message: Schema.String },
  Refreshed: {},
  ClickedTakeOver: {},
  ClickedGiveBack: {},
  ClickedClose: {},
  ClickedKeepOpen: {},
  ConfirmedClose: {},
})

/** The panel's thread, from the params the shell mounted it with; `''` when it was opened without one. */
const threadOf = (params: Readonly<Record<string, string>>): string => params['threadId'] ?? ''

/** `browser.snapshot` and `browser.screenshot` for this panel's thread, at mount and on each Refresh. */
export class LoadFrame extends Command.Service<LoadFrame>()('browser-panel/LoadFrame', {
  args: {},
  success: BrowserPanelMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const threadId = threadOf(yield* IslandParams)
      return () =>
        threadId === ''
          ? Effect.succeed(BrowserPanelMessage.Unattached())
          : frameOf(client)(threadId).pipe(
              Effect.match({
                onSuccess: frame => BrowserPanelMessage.Loaded(frame),
                onFailure: error => BrowserPanelMessage.Failed({ message: describeError(error) }),
              }),
            )
    }),
  )
}

/** The frame the person hands back: one capture of the state the agent inherits. */
export class CaptureScreen extends Command.Service<CaptureScreen>()('browser-panel/CaptureScreen', {
  args: {},
  success: BrowserPanelMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const threadId = threadOf(yield* IslandParams)
      return () =>
        threadId === ''
          ? Effect.succeed(BrowserPanelMessage.Unattached())
          : frameOf(client)(threadId).pipe(
              Effect.match({
                onSuccess: frame => BrowserPanelMessage.Captured(frame),
                onFailure: error => BrowserPanelMessage.Failed({ message: describeError(error) }),
              }),
            )
    }),
  )
}

/** `browser.close`: the person confirmed, so this is the one call that ends the browser and its profile. */
export class CloseBrowser extends Command.Service<CloseBrowser>()('browser-panel/CloseBrowser', {
  args: {},
  success: BrowserPanelMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const threadId = threadOf(yield* IslandParams)
      return () =>
        threadId === ''
          ? Effect.succeed(BrowserPanelMessage.Unattached())
          : client.invoke(browserClose, { threadId }).pipe(
              Effect.match({
                onSuccess: () => BrowserPanelMessage.Closed(),
                onFailure: error => BrowserPanelMessage.Failed({ message: describeError(error) }),
              }),
            )
    }),
  )
}

const BrowserPanelModel = Schema.Struct({
  threadId: Schema.String,
  url: Schema.String,
  title: Schema.String,
  /** The frame as base64 PNG; `''` until one is captured, and after the browser closed. */
  shot: Schema.String,
  /** When the frame was captured; `0` when there is none, so the caption never claims a time it does not have. */
  capturedAt: Schema.Int,
  /** Who holds the thread browser's input: the agent, or the person who took it over. */
  holder: Schema.Literals(['agent', 'person']),
  closed: Schema.Boolean,
  unattached: Schema.Boolean,
  confirmingClose: Schema.Boolean,
  busy: Schema.Boolean,
  notice: Schema.String,
  error: Schema.String,
})

type BrowserPanelModel = typeof BrowserPanelModel.Type

/** `14:32:05` in UTC, the moment every reader reads the same way: a capture time, not a place. */
const clock = (at: number): string => new Date(at).toISOString().slice(11, 19)

const holderText = (holder: BrowserPanelModel['holder']): string =>
  holder === 'person'
    ? 'You hold the browser: open it in a tab, drive it yourself, and give it back when the agent may go on.'
    : 'The agent holds the browser: it navigates and clicks, and this panel shows the last frame it captured.'

const styles = {
  head: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, margin: 0 }),
  thread: css.class({ fontFamily: 'mono', fontSize: 'sm', color: 'fg' }),
  title: css.class({ fontSize: 'md', fontWeight: 'medium', color: 'fg' }),
  url: css.class({ margin: 0, fontFamily: 'mono', fontSize: 'sm', color: 'fg-muted', overflowWrap: 'anywhere' }),
  frame: css.class({ margin: 0, display: 'flex', flexDirection: 'column', gap: 0.5 }),
  // The frame is bounded, not scaled to the panel: a screenshot keeps the page's own proportions and a phone gets a
  // short viewport instead of a 3000 px column.
  shot: css.class({
    boxSizing: 'border-box',
    display: 'block',
    width: '100%',
    height: 'auto',
    maxHeight: '62vh',
    objectFit: 'contain',
    backgroundColor: 'bg-muted',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
  }),
  actions: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center' }),
  link: css.class({ fontFamily: 'sans', fontSize: 'sm', color: 'accent-ink' }),
}

const BrowserPanelDef = Html.component({ name: 'BrowserPanel', model: BrowserPanelModel, message: BrowserPanelMessage, events: IslandEvents })

/** The frame, when there is one, with the moment it was captured. */
const frameView = BrowserPanelDef.fragment((h, model: BrowserPanelModel) =>
  model.shot === ''
    ? model.error === ''
      ? h.p.attr('id', 'browser-panel-noframe').class(settingsNote).children('No frame yet: Refresh captures the page the browser is on.')
      : []
    : h.figure
        .attr('id', 'browser-panel-frame')
        .class(styles.frame)
        .children(
          h.img
            .attr('data-browser-frame', model.url)
            .attr('src', `data:image/png;base64,${model.shot}`)
            .attr('alt', `The thread browser's page at ${model.url}`)
            .class(styles.shot),
          h.p
            .attr('data-browser-captured', String(model.capturedAt))
            .class(settingsNote)
            .children(`Captured ${clock(model.capturedAt)} · ${model.url}`),
        ),
)

/** The three controls, unless the browser is closed or the panel was opened without a thread. */
const actionsView = BrowserPanelDef.fragment((h, model: BrowserPanelModel) =>
  model.closed || model.unattached
    ? []
    : model.confirmingClose
      ? h.div
          .attr('data-browser-confirm', 'close')
          .attr('role', 'group')
          .attr('aria-label', 'Close this thread browser')
          .children(
            h.p
              .class(settingsNote)
              .children('Close the browser? The page it shows is lost and its profile is removed. An agent opens a new one when it needs one.'),
            h.div.class(styles.actions).children(
              Button(h, { props: { type: 'button', disabled: model.busy }, onPress: BrowserPanelMessage.ConfirmedClose() })
                .attr('data-browser-action', 'confirm-close')
                .class(buttonClasses.danger)
                .children('Close the browser'),
              Button(h, { props: { type: 'button' }, onPress: BrowserPanelMessage.ClickedKeepOpen() })
                .attr('data-browser-action', 'keep-open')
                .class(buttonClasses.ghostSm)
                .children('Keep it open'),
            ),
          )
      : h.div.class(styles.actions).children(
          Button(h, { props: { type: 'button', disabled: model.busy }, onPress: BrowserPanelMessage.Refreshed() })
            .attr('data-browser-action', 'refresh')
            .class(buttonClasses.secondarySm)
            .children('Refresh'),
          model.holder === 'agent'
            ? Button(h, { props: { type: 'button', disabled: model.busy || model.url === '' }, onPress: BrowserPanelMessage.ClickedTakeOver() })
                .attr('data-browser-action', 'take-over')
                .class(buttonClasses.primarySm)
                .children('Take over')
            : Button(h, { props: { type: 'button', disabled: model.busy }, onPress: BrowserPanelMessage.ClickedGiveBack() })
                .attr('data-browser-action', 'give-back')
                .class(buttonClasses.primarySm)
                .children('Give it back'),
          // The hand-off's other half: the person's own way in, named as a link they press, not a URL they copy.
          model.holder === 'person' && model.url !== ''
            ? h.a
                .attr('data-browser-open', model.url)
                .attr('href', model.url)
                .attr('target', '_blank')
                .attr('rel', 'noreferrer noopener')
                .class(styles.link)
                .children('Open in a tab')
            : [],
          Button(h, { props: { type: 'button', disabled: model.busy }, onPress: BrowserPanelMessage.ClickedClose() })
            .attr('data-browser-action', 'close')
            .class(buttonClasses.dangerGhost)
            .children('Close'),
        ),
)

export const BrowserPanelNoDeps = BrowserPanelDef.make({
  init: $ =>
    $.set({
      threadId: '',
      url: '',
      title: '',
      shot: '',
      capturedAt: 0,
      holder: 'agent',
      closed: false,
      unattached: false,
      confirmingClose: false,
      busy: true,
      notice: '',
      error: '',
    }).run(LoadFrame.make()),
  update: {
    Loaded: ($, { threadId, url, title, shot, capturedAt }) => $.evolve({ threadId, url, title, shot, capturedAt, busy: false, unattached: false, error: '' }),
    Captured: ($, { url, title, shot, capturedAt }) => $.evolve({ url, title, shot, capturedAt, busy: false, error: '' }),
    Closed: $ =>
      $.evolve({
        closed: true,
        busy: false,
        confirmingClose: false,
        shot: '',
        capturedAt: 0,
        notice: 'Closed: this thread has no browser and no profile left. An agent opens a new one when it needs one.',
      }),
    Unattached: $ => $.evolve({ unattached: true, busy: false }),
    Failed: ($, { message }) => $.evolve({ busy: false, confirmingClose: false, error: message }),
    Refreshed: $ => $.evolve({ busy: true, notice: '', error: '' }).run(LoadFrame.make()),
    // Who holds the input is the whole hand-off: the agent stops capturing, and the person gets the URL as a link.
    ClickedTakeOver: $ => $.evolve({ holder: 'person', notice: 'The browser is yours: captures paused until you give it back.' }),
    ClickedGiveBack: $ => $.evolve({ holder: 'agent', busy: true, notice: '', error: '' }).run(CaptureScreen.make()),
    ClickedClose: $ => $.evolve({ confirmingClose: true, notice: '', error: '' }),
    ClickedKeepOpen: $ => $.evolve({ confirmingClose: false, notice: 'Kept open: the page and its profile are as they were.' }),
    ConfirmedClose: $ => $.evolve({ busy: true, confirmingClose: false, notice: '', error: '' }).run(CloseBrowser.make()),
  },
  view: (h, model) =>
    h.section
      .attr('id', 'browser-panel')
      .attr('aria-busy', String(model.busy))
      .attr('data-browser-state', model.closed ? 'closed' : model.unattached ? 'unattached' : 'live')
      .class(settingsPanel)
      .children(
        model.unattached
          ? h.p
              .attr('id', 'browser-panel-orphan')
              .class(settingsNote)
              .children(
                'This panel was opened without a thread: open it beside a thread (⌘K, "Open Thread browser") so it shows that thread\'s browser, and it closes with that thread.',
              )
          : h.p.class(styles.head).children(
              h.span
                .attr('data-browser-thread', model.threadId)
                .class(styles.thread)
                .children(`thread ${model.threadId.slice(0, 8)}`),
              model.title === '' ? [] : h.span.attr('data-browser-title', '').class(styles.title).children(model.title),
              model.url === '' ? [] : h.span.attr('data-browser-url', '').class(styles.url).children(model.url),
            ),
        model.closed || model.unattached ? [] : h.p.attr('data-browser-holder', model.holder).class(settingsNote).children(holderText(model.holder)),
        model.closed
          ? h.p
              .attr('id', 'browser-panel-closed')
              .class(settingsNote)
              .children('The browser closes with its thread: archiving or purging the thread leaves no Chromium and no profile either.')
          : frameView(h, model),
        model.error === ''
          ? h.p.attr('id', 'browser-panel-error')
          : h.p.attr('id', 'browser-panel-error').attr('role', 'alert').class(inlineError).children(model.error),
        model.notice === ''
          ? []
          : h.p.attr('id', 'browser-panel-notice').attr('data-browser-notice', '').attr('role', 'status').class(settingsNote).children(model.notice),
        actionsView(h, model),
      ),
})

/** The panel on Effect UI: its reads and its one write all run through the page's own connection. */
export const BrowserPanel = BrowserPanelNoDeps.pipe(Component.provide([LoadFrame.layer, CaptureScreen.layer, CloseBrowser.layer], { local: true }))

/** What the panel tells the shell: the one upward event an island has (`effect-ui/island.ts`). */
export const BrowserPanelEvents = IslandEvents

export default { component: BrowserPanel, events: BrowserPanelEvents } satisfies IslandModule
