import { Command, Subscription, UiSchema } from '@effect/ui'
import { loadChunk } from '@notrecode/web-plugin/chunk-load'
import { PageThemeHost } from '@notrecode/web-plugin/page-theme'
import { Effect, Layer, Match, Option, Queue, Schema, Stream } from 'effect'
import { describeError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'
import { FrameRate, PageTheme, themeModes, themeNames, WebTheme } from '../theme.ts'
import { followWebSettings } from '../web-settings.ts'

/**
 * Light, dark or the system's scheme, and the built-in themes, as a part of the Effect UI shell (`views/theme.ts` on
 * Foldkit): the switch in the rail, Settings and the palette send `Chose`; the page repaints at once and saves
 * `web.theme` for the installation, which repaints every other page.
 */
export const ThemeModel = Schema.Struct({
  theme: WebTheme,
  /** Why the choice could not be saved for the installation (it still applies to this page). */
  notice: Schema.String,
  /** One save at a time: `saving` while one is in flight, `queued` the latest choice made meanwhile. */
  saving: Schema.Boolean,
  queued: Schema.NullOr(WebTheme),
  /** What the active profile asks (`theme` in its document); it wins over `web.theme` until the person picks one. */
  profile: Schema.Struct({ mode: Schema.optionalKey(Schema.Literals(themeModes)), name: Schema.optionalKey(Schema.Literals(themeNames)) }),
  /** The theme the page has painted: the switch shows it, so the switch and the page never disagree for a frame. */
  shown: WebTheme,
  /**
   * A theme the palette's quick pick is over, painted for this page alone (`Chose` saves it, `PreviewEnded` puts the
   * page back): the preview the installation's `web.theme` never sees.
   */
  preview: Schema.NullOr(WebTheme),
})
export type ThemeModel = typeof ThemeModel.Type

export const ThemeMessage = UiSchema.TaggedEnum({
  Loaded: { theme: WebTheme },
  Chose: {
    mode: Schema.optionalKey(Schema.Literals(themeModes)),
    name: Schema.optionalKey(WebTheme.fields.name),
    motion: Schema.optionalKey(Schema.Boolean),
    /** A frame cap for a moving decoration; `null` gives each decoration its own again. */
    fps: Schema.optionalKey(Schema.NullOr(FrameRate)),
  },
  ProfileAsked: { theme: Schema.NullOr(Schema.String) },
  SystemChanged: {},
  /** The quick pick moved over a theme: paint it here, save nothing. */
  Preview: {
    mode: Schema.optionalKey(Schema.Literals(themeModes)),
    name: Schema.optionalKey(WebTheme.fields.name),
    motion: Schema.optionalKey(Schema.Boolean),
  },
  /** The quick pick closed without a pick (Escape): the page goes back to the theme it has. */
  PreviewEnded: {},
  Painted: { theme: WebTheme },
  Saved: { theme: WebTheme },
  Failed: { message: Schema.String },
})
export type ThemeMessage = typeof ThemeMessage.Type

const themeKey = 'web.theme'

/**
 * Whether a decoration is up or a paint that may draw one is in flight, so a built-in theme loads the painter chunk only
 * to take one down.
 */
let decorated = false
/** The newest paint: an older one still reading `ui.contributions` paints nothing once a newer one started. */
let latestPaint = 0

/**
 * A contributed theme's colours and decoration, painted by a lazy chunk (`theme-painter.ts`) so the entry carries none
 * of it. Best effort: a page that cannot read the contributions keeps the rules it painted last.
 */
const paintContributed = (theme: WebTheme) =>
  Effect.gen(function* () {
    const paint = ++latestPaint
    if (PageTheme.isBuiltIn(theme.name) && !decorated) return
    decorated = true
    const current = () => paint === latestPaint
    const painter = yield* loadChunk(() => import('../theme-painter.ts'))
    const up = yield* painter.paintTheme({ theme, current })
    if (current()) decorated = up
    // oxlint-disable-next-line effect-antislop/no-silent-error-swallow -- best effort: the rules painted last stay, and the next Loaded paints again.
  }).pipe(Effect.catch(() => Effect.void))

class PaintTheme extends Command.Service<PaintTheme>()('PaintTheme', { args: { theme: WebTheme }, success: ThemeMessage }) {
  static readonly layer = this.toLayer(
    Effect.map(
      KernelClient,
      client =>
        ({ theme }: { readonly theme: WebTheme }) =>
          Effect.sync(() => PageTheme.apply(theme)).pipe(
            Effect.andThen(Effect.provideService(paintContributed(theme), KernelClient, client)),
            Effect.as(ThemeMessage.Painted({ theme })),
          ),
    ),
  )
}

/**
 * The page's theme for a plugin's view (`PageThemeHost`: the setup page's theme screen, on the shell or on a page of its
 * own): this browser's last paint, and a pick painted over it the way `PaintTheme` paints the switch's.
 */
const hostLayer = Layer.effect(
  PageThemeHost,
  Effect.map(KernelClient, client =>
    PageThemeHost.of({
      stored: PageTheme.stored,
      paint: pick => {
        const stored = PageTheme.stored()
        const theme: WebTheme = { ...stored, mode: pick.mode ?? stored.mode, name: pick.name ?? stored.name }
        return Effect.sync(() => PageTheme.apply(theme)).pipe(
          Effect.andThen(Effect.provideService(paintContributed(theme), KernelClient, client)),
          Effect.as(theme),
        )
      },
    }),
  ),
)

class SaveTheme extends Command.Service<SaveTheme>()('SaveTheme', { args: { theme: WebTheme }, success: ThemeMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ theme }: { readonly theme: WebTheme }) =>
        loadChunk(() => import('@notrecode/config/contracts')).pipe(
          Effect.flatMap(contracts => client.invoke(contracts.configSet, { key: themeKey, value: theme })),
          Effect.as(ThemeMessage.Saved({ theme })),
          Effect.catch(error =>
            Effect.succeed(
              ThemeMessage.Failed({
                message: `${describeError(error)} The theme applies to this page only; enable the web built-in (notre plugins enable web) to keep it for every page.`,
              }),
            ),
          ),
        )
    }),
  )
}

interface ThemeStep {
  readonly model: ThemeModel
  readonly commands: ReadonlyArray<Command.Command<ThemeMessage, SaveTheme | PaintTheme>>
}

/** The theme the page paints: the profile's asks over the installation's choice. */
const painted = (model: ThemeModel): WebTheme => ({
  ...model.theme,
  mode: model.profile.mode ?? model.theme.mode,
  name: model.profile.name ?? model.theme.name,
})

const same = (a: WebTheme, b: WebTheme) => a.mode === b.mode && a.name === b.name && a.motion === b.motion && a.fps === b.fps

const init = (): ThemeStep => {
  const theme = PageTheme.stored()
  return { model: { theme, notice: '', saving: false, queued: null, profile: {}, shown: theme, preview: null }, commands: [PaintTheme.make({ theme })] }
}

/** The save in flight finished: the choice made meanwhile goes next, if any. */
const saveNext = (model: ThemeModel): ThemeStep =>
  model.queued === null
    ? { model: { ...model, saving: false }, commands: [] }
    : { model: { ...model, queued: null }, commands: [SaveTheme.make({ theme: model.queued })] }

const update = (model: ThemeModel, message: ThemeMessage): ThemeStep => {
  return Match.valueTags(message, {
    // A contributed theme painted from the cache before the page connected reads its entry again: its decoration and
    // any change to its colours arrive with the first answer.
    Loaded: (message): ThemeStep => {
      if (model.saving) return { model, commands: [] }
      // A preview is what the page paints until it ends: the installation's own choice waits behind it.
      if (model.preview !== null) return { model: { ...model, theme: message.theme }, commands: [] }
      if (same(message.theme, model.theme))
        return { model, commands: PageTheme.isBuiltIn(painted(model).name) ? [] : [PaintTheme.make({ theme: painted(model) })] }
      return { model: { ...model, theme: message.theme }, commands: [PaintTheme.make({ theme: painted({ ...model, theme: message.theme }) })] }
    },
    // A person's pick wins over the profile's for this page: the switch must not look broken.
    Chose: (message): ThemeStep => {
      const motion = message.motion ?? model.theme.motion
      const fps = message.fps === undefined ? model.theme.fps : (message.fps ?? undefined)
      const [mode, name] = [message.mode ?? model.theme.mode, message.name ?? model.theme.name]
      const moving = motion === undefined ? { mode, name } : { mode, name, motion }
      const theme: WebTheme = fps === undefined ? moving : { ...moving, fps }
      if (model.saving) return { model: { ...model, theme, notice: '', queued: theme, profile: {}, preview: null }, commands: [PaintTheme.make({ theme })] }
      return {
        model: { ...model, theme, notice: '', saving: true, profile: {}, preview: null },
        commands: [PaintTheme.make({ theme }), SaveTheme.make({ theme })],
      }
    },
    // The quick pick's arrow keys: the page paints the theme they are over, and nothing is saved until Enter.
    Preview: (message): ThemeStep => {
      const base = painted(model)
      // A row may name a theme, a scheme, or only the motion: what it leaves out is the theme the page has.
      const [mode, name] = [message.mode ?? base.mode, message.name ?? base.name]
      const motion = message.motion ?? base.motion
      const moving = motion === undefined ? { mode, name } : { mode, name, motion }
      const previewed: WebTheme = base.fps === undefined ? moving : { ...moving, fps: base.fps }
      return { model: { ...model, preview: previewed }, commands: [PaintTheme.make({ theme: previewed })] }
    },
    // Escape: back to the theme the page had, and nothing to paint when no preview was up.
    PreviewEnded: (): ThemeStep => {
      if (model.preview === null) return { model, commands: [] }
      return { model: { ...model, preview: null }, commands: [PaintTheme.make({ theme: painted({ ...model, preview: null }) })] }
    },
    ProfileAsked: (message): ThemeStep => {
      const next = { ...model, profile: message.theme === null ? {} : PageTheme.fromWords(message.theme) }
      return { model: next, commands: [PaintTheme.make({ theme: next.preview ?? painted(next) })] }
    },
    SystemChanged: (): ThemeStep => ({ model, commands: [PaintTheme.make({ theme: model.preview ?? painted(model) })] }),
    Painted: (message): ThemeStep => ({ model: { ...model, shown: message.theme }, commands: [] }),
    Saved: (): ThemeStep => saveNext(model),
    Failed: (message): ThemeStep => saveNext({ ...model, notice: message.message }),
  })
}

/** `web.theme` now, and again after each change from any client (the CLI, an agent, another page). */
const installationTheme: Stream.Stream<ThemeMessage, never, KernelClient> = followWebSettings([themeKey]).pipe(
  Stream.flatMap(([value]) =>
    Option.match(Option.flatMap(Option.fromNullishOr(value), PageTheme.decode), {
      onNone: () => Stream.empty,
      onSome: theme => Stream.make(ThemeMessage.Loaded({ theme })),
    }),
  ),
)

const systemScheme: Stream.Stream<ThemeMessage> = Stream.callback<ThemeMessage>(queue =>
  Effect.gen(function* () {
    yield* Effect.acquireRelease(
      Effect.sync(() => PageTheme.onSystemScheme(() => Queue.offerUnsafe(queue, ThemeMessage.SystemChanged()))),
      stop => Effect.sync(stop),
    )
    return yield* Effect.never
  }),
)

const subscriptions = <M>(model: ThemeModel, wrap: (message: ThemeMessage) => M): ReadonlyArray<Subscription.Subscription<M, KernelClient>> => [
  Subscription.make('theme-installation', installationTheme.pipe(Stream.map(wrap))),
  // Following the system: the OS switching to dark repaints at once.
  Subscription.make('theme-system', model.theme.mode === 'system', following => (following ? systemScheme.pipe(Stream.map(wrap)) : Stream.empty)),
]

export class ThemePart {
  static readonly layer = Layer.mergeAll(SaveTheme.layer, PaintTheme.layer)
  static readonly hostLayer = hostLayer
  static readonly init = init
  static readonly update = update
  static readonly subscriptions = subscriptions
  /** What `PaintTheme` runs past `PageTheme.apply`: the contributed colours and decoration. */
  static readonly paint = paintContributed
}
