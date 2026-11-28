import { Duration, Effect, Schema } from 'effect'
import { Command, Runtime, type Update } from 'foldkit'
import { defineMessageUnion } from 'foldkit/message'
import type { HtmlBuilder } from 'foldkit/html'
import { copyText } from '../clipboard.ts'
import { classes, phoneTargets } from '../design/common.ts'
import { css } from '../design/css.ts'
import { ThreadView, type ThreadViewModel } from '../views/thread-view.ts'
import { threadReplay } from './player.ts'
import { webReplayOperations } from './scene.ts'

/**
 * The replay page: a `.maoreplay` opened in the real thread view, with the controls an offline player needs and a banner
 * that says so. The archive is read once — from `?replay=<url>` or the file picker — then folded into one waypoint per
 * recorded input, so play, step and seek are pure Model changes over the waypoints the fold produced. No code here
 * reaches a kernel: `player.ts` serves every answer from the archive, and the page never builds a transport.
 *
 * The banner is not decoration: the same timeline and composer draw exactly as they do live, so a replay that did not
 * announce itself would be a screenshot nobody could tell from a session.
 */

/** How fast the player steps, slowest to fastest: one waypoint per tick, so a four-way speed is a quarter of the delay. */
export const replaySpeeds = [0.5, 1, 2, 4] as const

/** The delay between two waypoints at 1x. */
const tickMillis = 800

const Waypoint = Schema.Struct({
  /** The record the fold stopped at: what seeking asks for again. */
  seq: Schema.Int,
  /** The Message that moved the view there (`Submitted`, `ReceivedEvents`), or `end` for the last boundary. */
  tag: Schema.String,
  model: ThreadView.Model,
})

const Model = Schema.Struct({
  /** What the person opened: the served path or the picked file's name. */
  name: Schema.String,
  /** The archive's own text, kept so `Copy` hands over exactly the bytes that were opened. */
  archive: Schema.String,
  waypoints: Schema.Array(Waypoint),
  index: Schema.Int,
  playing: Schema.Boolean,
  speed: Schema.Number,
  /** What the last `Copy` did, so the button reports it instead of silently doing nothing. */
  copied: Schema.Literals(['none', 'copied', 'failed']),
})
type Model = typeof Model.Type

const Message = defineMessageUnion({
  Played: {},
  Paused: {},
  Stepped: { by: Schema.Int },
  Sought: { index: Schema.Int },
  Sped: { speed: Schema.Number },
  Ticked: {},
  CopyAsked: {},
  Copied: {},
  CopyFailed: { reason: Schema.String },
  /** What the read-only thread view sent (a draft keystroke, a submit): dropped, the replay is not a live composer. */
  ThreadActed: { message: ThreadView.Message },
})
type Message = typeof Message.Type

const Tick = Command.define('ReplayTick', {
  args: { afterMillis: Schema.Int },
  messages: [Message.Ticked],
  execute: ({ afterMillis }: { readonly afterMillis: number }) => Effect.sleep(Duration.millis(afterMillis)).pipe(Effect.as(Message.Ticked())),
})

/**
 * `Copy`: the archive's own text on the clipboard, so it can be pasted into a bug report without finding the file again.
 * The text is the bytes that were opened, never a re-encoding, so a copied replay is the same recording.
 * `clipboard.ts` owns the secure-context fallback, so the button also works on a page opened over plain HTTP.
 */
const Copy = Command.define('ReplayCopy', {
  args: { archive: Schema.String },
  messages: [Message.Copied, Message.CopyFailed],
  execute: ({ archive }: { readonly archive: string }) =>
    copyText(archive).pipe(Effect.map(copied => (copied ? Message.Copied() : Message.CopyFailed({ reason: 'this browser refused the copy' })))),
})

/** The timeline the shell places, as the page's own submodel view: the thread view, narrowed to the part a replay shows. */
const threadView = () => {
  const view = ThreadView.view
  if (view === undefined) throw new Error('the thread view has no view, so the replay cannot draw the timeline')
  return view
}

const lastIndex = (model: Model) => model.waypoints.length - 1

const clamp = (model: Model, index: number) => Math.min(Math.max(index, 0), lastIndex(model))

/** The waypoint the view shows, refused only if the archive had none: `mountReplayPage` builds at least one. */
const current = (model: Model): ThreadViewModel => {
  const waypoint = model.waypoints[clamp(model, model.index)]
  if (waypoint === undefined) throw new Error('the replay page has no waypoint to draw')
  return waypoint.model
}

const update = (model: Model, message: Message): Update.Return<Model, Message> => {
  if (message._tag === 'Played') return { model: { ...model, playing: true }, commands: [Tick({ afterMillis: Math.round(tickMillis / model.speed) })] }
  if (message._tag === 'Paused') return { model: { ...model, playing: false }, commands: [] }
  if (message._tag === 'Stepped') return { model: { ...model, index: clamp(model, model.index + message.by), playing: false }, commands: [] }
  if (message._tag === 'Sought') return { model: { ...model, index: clamp(model, message.index), playing: false }, commands: [] }
  if (message._tag === 'Sped') return { model: { ...model, speed: message.speed }, commands: [] }
  if (message._tag === 'CopyAsked') return { model, commands: [Copy({ archive: model.archive })] }
  if (message._tag === 'Copied') return { model: { ...model, copied: 'copied' }, commands: [] }
  if (message._tag === 'CopyFailed') return { model: { ...model, copied: 'failed' }, commands: [] }
  if (message._tag === 'ThreadActed') return { model, commands: [] }
  // A tick ends the recording where it ends: the last waypoint stops playing instead of waiting for another.
  if (model.playing === false) return { model, commands: [] }
  if (model.index >= lastIndex(model)) return { model: { ...model, playing: false }, commands: [] }
  return {
    model: { ...model, index: model.index + 1 },
    commands: [Tick({ afterMillis: Math.round(tickMillis / model.speed) })],
  }
}

const styles = {
  page: css.class({ display: 'flex', flexDirection: 'column', minHeight: '100dvh', backgroundColor: 'bg' }),
  banner: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 0.75,
    paddingBlock: 0.75,
    paddingInline: 1.5,
    phone: { paddingInline: 1 },
    backgroundColor: 'warning-subtle',
    color: 'fg',
    fontSize: 'sm',
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'warning',
  }),
  bannerTitle: css.class({ textTransform: 'uppercase', letterSpacing: 'open', fontSize: 'xs', fontWeight: 700 }),
  bannerDetail: css.class({ color: 'fg-muted', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  controls: css.class({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 1,
    paddingBlock: 0.75,
    paddingInline: 1.5,
    phone: { paddingInline: 1 },
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
  }),
  button: css.class({
    paddingBlock: 0.25,
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'sm',
    backgroundColor: 'bg-muted',
    color: 'fg',
    fontSize: 'sm',
    cursor: 'pointer',
  }),
  seek: css.class({ flex: 1, minWidth: '8rem', accentColor: 'accent' }),
  frame: css.class({ color: 'fg-muted', fontFamily: 'mono', fontSize: 'sm', whiteSpace: 'nowrap' }),
  body: css.class({ flex: 1, display: 'flex', flexDirection: 'column', paddingInline: 1.5, phone: { paddingInline: 0 }, paddingBlock: 1, minHeight: 0 }),
  loader: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    maxWidth: '32rem',
    marginInline: 'auto',
    paddingBlockStart: '3rem',
    paddingInline: 2,
    color: 'fg',
  }),
  loaderTitle: css.class({ fontSize: 'lg', fontWeight: 600, margin: 0 }),
  loaderNote: css.class({ color: 'fg-muted', fontSize: 'sm', margin: 0 }),
  error: css.class({ color: 'danger', fontSize: 'sm' }),
}

const view = (model: Model, h: HtmlBuilder<Message>) => {
  const thread = current(model)
  const total = model.waypoints.length
  const waypoint = model.waypoints[clamp(model, model.index)]
  const body = h.div(
    [h.Class(styles.page), h.Id('replay-page')],
    [
      h.div(
        [h.Class(styles.banner), h.Id('replay-banner'), h.Attribute('role', 'status')],
        [h.span([h.Class(styles.bannerTitle)], ['Replay']), h.span([h.Class(styles.bannerDetail)], [`${model.name} · ${thread.threadId} · offline, not live`])],
      ),
      h.div(
        [h.Class(styles.controls), h.Id('replay-controls')],
        [
          h.button(
            [
              h.Type('button'),
              h.Class(classes(styles.button, phoneTargets)),
              h.Id('replay-play'),
              h.AriaPressed(model.playing ? 'true' : 'false'),
              // Nothing left to play at the recording's end: Play would be a control that does nothing.
              h.Disabled(!model.playing && model.index >= lastIndex(model)),
              h.OnClick(model.playing ? Message.Paused() : Message.Played()),
            ],
            [model.playing ? 'Pause' : 'Play'],
          ),
          h.button(
            [h.Type('button'), h.Class(styles.button), h.Id('replay-step-back'), h.Disabled(model.index <= 0), h.OnClick(Message.Stepped({ by: -1 }))],
            ['Previous'],
          ),
          h.button(
            [
              h.Type('button'),
              h.Class(styles.button),
              h.Id('replay-step-forward'),
              h.Disabled(model.index >= lastIndex(model)),
              h.OnClick(Message.Stepped({ by: 1 })),
            ],
            ['Next'],
          ),
          h.input([
            h.Type('range'),
            h.Class(styles.seek),
            h.Id('replay-seek'),
            h.Min('0'),
            h.Max(String(Math.max(total - 1, 0))),
            h.Value(String(model.index)),
            h.AriaLabel('Waypoint'),
            h.OnInput(value => Message.Sought({ index: Number.parseInt(value, 10) })),
          ]),
          h.select(
            [h.Class(styles.button), h.Id('replay-speed'), h.AriaLabel('Speed'), h.OnInput(value => Message.Sped({ speed: Number(value) }))],
            replaySpeeds.map(speed => h.option([h.Value(String(speed)), ...(speed === model.speed ? [h.Selected(true)] : [])], [`${speed}x`])),
          ),
          h.span([h.Class(styles.frame), h.Id('replay-position')], [`${model.index + 1}/${total}${waypoint === undefined ? '' : ` · ${waypoint.tag}`}`]),
          h.button(
            [
              h.Type('button'),
              h.Class(styles.button),
              h.Id('replay-copy'),
              h.Title('Copy this replay, to attach it to a bug report'),
              h.OnClick(Message.CopyAsked()),
            ],
            [model.copied === 'copied' ? 'Copied' : model.copied === 'failed' ? 'Copy failed' : 'Copy'],
          ),
        ],
      ),
      h.div(
        [h.Class(styles.body), h.Id('replay-thread')],
        [
          h.submodel({
            slotId: 'replay-thread',
            model: thread,
            view: threadView(),
            viewInputs: { part: 'timeline' },
            toParentMessage: message => Message.ThreadActed({ message }),
          }),
        ],
      ),
    ],
  )
  return { title: 'Replay · maocode', body }
}

/** The page's own variables: the loaded archive's waypoints and the controls over them. */
export interface ReplayPageOptions {
  readonly container: HTMLElement
  /** `globalThis.location.search`: `?replay=<url>` loads a served file instead of asking for one. */
  readonly search: string
}

/**
 * Why a page cannot open what a person gave it: the served URL that did not answer, the file that could not be read, or
 * the archive that does not decode. `reason` is what happened, `hint` the next step, and both are safe to draw.
 */
class ReplayOpenFailure extends Schema.TaggedError<ReplayOpenFailure>()('ReplayOpenFailure', {
  reason: Schema.String,
  hint: Schema.String,
}) {}

const readServed = (url: string) =>
  Effect.tryPromise({
    try: async () => {
      const response = await fetch(url, { cache: 'no-store' })
      if (!response.ok) throw new Error(`the server answered ${String(response.status)}`)
      return await response.text()
    },
    catch: error =>
      new ReplayOpenFailure({
        reason: `${url} could not be read: ${error instanceof Error ? error.message : String(error)}`,
        hint: 'Serve the file from this page’s own origin, or open it with the file picker.',
      }),
  })

/** The file picker a person without `?replay=` uses: one input, and the archive read once it is chosen. */
const pickFile = (container: HTMLElement) =>
  Effect.tryPromise({
    try: () =>
      new Promise<{ readonly name: string; readonly archive: string }>((resolve, reject) => {
        const page = document.createElement('div')
        page.id = 'replay-loader'
        page.className = styles.loader
        const title = document.createElement('h1')
        title.className = styles.loaderTitle
        title.textContent = 'Open a replay'
        const note = document.createElement('p')
        note.className = styles.loaderNote
        note.textContent = 'A .maoreplay recorded with `mao replay record`, or one attached to a bug report.'
        const input = document.createElement('input')
        input.id = 'replay-file'
        input.type = 'file'
        input.accept = '.maoreplay'
        input.addEventListener('change', () => {
          const file = input.files?.[0]
          if (file === undefined) return reject(new Error('no file chosen'))
          file
            .text()
            .then(archive => resolve({ name: file.name, archive }))
            .catch(() => reject(new Error(`${file.name} could not be read`)))
        })
        page.append(title, note, input)
        container.replaceChildren(page)
      }),
    catch: error =>
      new ReplayOpenFailure({
        reason: error instanceof Error ? error.message : String(error),
        hint: 'Choose a `.maoreplay` file: one recorded with `mao replay record`, or the one a bug report attached.',
      }),
  })

/** What reading a recording can fail with, so the page names its reason without a cast. */
type ReadingFailure = Effect.Error<ReturnType<typeof threadReplay>>

/**
 * Why a `.maoreplay` does not decode, in the words its own error carries. These are `Schema.TaggedError`s with no
 * `message` field, so `error.message` is the empty string: the fields are the reason, and a page that printed nothing
 * would leave a person with a title and no next step.
 */
const reasonOf = (failure: ReadingFailure): ReplayOpenFailure => {
  if (failure._tag === 'ReplayMalformed') return new ReplayOpenFailure({ reason: `line ${failure.line}: ${failure.reason}`, hint: failure.hint })
  if (failure._tag === 'ReplayUnsupported') return new ReplayOpenFailure({ reason: `${failure.field} ${failure.value}`, hint: failure.hint })
  return new ReplayOpenFailure({ reason: `${failure.path}: expected ${failure.expected}, got ${failure.actual}`, hint: failure.hint })
}

/**
 * One waypoint per recorded input, plus the boundary after the last record: what the seek bar spans. They come from one
 * fold, because a record's dispatch can generate messages recorded after it (a submit starts a run whose call and items
 * follow): folding to a single record's seq would cut that dispatch short and the fold would stop on the missing
 * witness. Seeking is then a pure Model change — the waypoints are already computed, and no effect is reversed.
 */
const waypointsOf = (archive: string) =>
  Effect.gen(function* () {
    const replay = yield* threadReplay({ archive, operations: webReplayOperations }).pipe(Effect.mapError(reasonOf))
    const full = yield* Effect.scoped(replay.run()).pipe(Effect.mapError(reasonOf))
    const waypoints = [
      ...full.markers.map(marker => ({ seq: marker.seq, tag: marker.tag, model: marker.model })),
      { seq: Number.MAX_SAFE_INTEGER, tag: 'end', model: full.model },
    ]
    return { full, waypoints }
  })

const fail = (container: HTMLElement, failure: ReplayOpenFailure) => {
  const page = document.createElement('div')
  page.id = 'replay-loader'
  page.className = styles.loader
  const title = document.createElement('h1')
  title.className = styles.loaderTitle
  title.textContent = 'This replay cannot be opened'
  const error = document.createElement('p')
  error.id = 'replay-error'
  error.className = styles.error
  error.textContent = `${failure.reason}. ${failure.hint}`
  page.append(title, error)
  container.replaceChildren(page)
}

/** Mounts the player once the archive is in hand; a file that does not decode renders the reason, never a blank page. */
export const mountReplayPage = (options: ReplayPageOptions) =>
  Effect.gen(function* () {
    // `?replay` alone asks for a file; `?replay=<url>` reads the one named. An empty value is the bare form, not a URL
    // to fetch, because that is what a person gets when they type the flag themselves.
    const requested = new URLSearchParams(options.search).get('replay')
    const loaded = yield* (
      requested === null || requested === '' ? pickFile(options.container) : readServed(requested).pipe(Effect.map(archive => ({ name: requested, archive })))
    ).pipe(Effect.match({ onSuccess: value => value, onFailure: error => error }))
    if (loaded instanceof ReplayOpenFailure) {
      fail(options.container, loaded)
      return
    }
    const prepared = yield* waypointsOf(loaded.archive).pipe(Effect.match({ onSuccess: value => value, onFailure: error => error }))
    if (prepared instanceof ReplayOpenFailure) {
      fail(options.container, prepared)
      return
    }
    const initial: Model = {
      name: loaded.name,
      archive: loaded.archive,
      waypoints: prepared.waypoints,
      index: 0,
      playing: false,
      speed: 1,
      copied: 'none',
    }
    yield* Effect.sync(() => {
      Runtime.run(
        Runtime.makeApplication({
          Model,
          init: () => ({ model: initial, commands: [] }),
          update,
          view,
          container: options.container,
        }),
      )
    })
  })
