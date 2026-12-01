import { Command, Subscription, UiSchema } from '@effect/ui'
import { loadChunk } from '@maocode/web-plugin/chunk-load'
import { Effect, Option, Queue, Schema, Stream } from 'effect'
import { describeError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'
import { PageTheme, themeModes, themeNames, WebTheme } from '../theme.ts'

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
})
export type ThemeModel = typeof ThemeModel.Type

export const ThemeMessage = UiSchema.TaggedEnum({
  Loaded: { theme: WebTheme },
  Chose: { mode: Schema.optionalKey(Schema.Literals(themeModes)), name: Schema.optionalKey(Schema.Literals(themeNames)) },
  ProfileAsked: { theme: Schema.NullOr(Schema.String) },
  SystemChanged: {},
  Painted: { theme: WebTheme },
  Saved: { theme: WebTheme },
  Failed: { message: Schema.String },
})
export type ThemeMessage = typeof ThemeMessage.Type

const themeKey = 'web.theme'

const PaintTheme = Command.make('PaintTheme', { args: { theme: WebTheme } }, ({ theme }) =>
  Effect.sync(() => {
    PageTheme.apply(theme)
    return ThemeMessage.Painted({ theme })
  }),
)

class SaveTheme extends Command.Service<SaveTheme>()('SaveTheme', { args: { theme: WebTheme }, success: ThemeMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ theme }: { readonly theme: WebTheme }) =>
        loadChunk(() => import('@maocode/config/contracts')).pipe(
          Effect.flatMap(contracts => client.invoke(contracts.configSet, { key: themeKey, value: { mode: theme.mode, name: theme.name } })),
          Effect.as(ThemeMessage.Saved({ theme })),
          Effect.catch(error =>
            Effect.succeed(
              ThemeMessage.Failed({
                message: `${describeError(error)} The theme applies to this page only; enable the web built-in (mao plugins enable web) to keep it for every page.`,
              }),
            ),
          ),
        )
    }),
  )
}

interface ThemeStep {
  readonly model: ThemeModel
  readonly commands: ReadonlyArray<Command.Command<ThemeMessage, SaveTheme>>
}

/** The theme the page paints: the profile's asks over the installation's choice. */
const painted = (model: ThemeModel): WebTheme => ({ mode: model.profile.mode ?? model.theme.mode, name: model.profile.name ?? model.theme.name })

const same = (a: WebTheme, b: WebTheme) => a.mode === b.mode && a.name === b.name

const init = (): ThemeStep => {
  const theme = PageTheme.stored()
  return { model: { theme, notice: '', saving: false, queued: null, profile: {}, shown: theme }, commands: [PaintTheme.make({ theme })] }
}

/** The save in flight finished: the choice made meanwhile goes next, if any. */
const saveNext = (model: ThemeModel): ThemeStep =>
  model.queued === null
    ? { model: { ...model, saving: false }, commands: [] }
    : { model: { ...model, queued: null }, commands: [SaveTheme.make({ theme: model.queued })] }

const update = (model: ThemeModel, message: ThemeMessage): ThemeStep => {
  switch (message._tag) {
    case 'Loaded':
      return same(message.theme, model.theme) || model.saving
        ? { model, commands: [] }
        : { model: { ...model, theme: message.theme }, commands: [PaintTheme.make({ theme: painted({ ...model, theme: message.theme }) })] }
    // A person's pick wins over the profile's for this page: the switch must not look broken.
    case 'Chose': {
      const theme = { mode: message.mode ?? model.theme.mode, name: message.name ?? model.theme.name }
      if (model.saving) return { model: { ...model, theme, notice: '', queued: theme, profile: {} }, commands: [PaintTheme.make({ theme })] }
      return { model: { ...model, theme, notice: '', saving: true, profile: {} }, commands: [PaintTheme.make({ theme }), SaveTheme.make({ theme })] }
    }
    case 'ProfileAsked': {
      const next = { ...model, profile: message.theme === null ? {} : PageTheme.fromWords(message.theme) }
      return { model: next, commands: [PaintTheme.make({ theme: painted(next) })] }
    }
    case 'SystemChanged':
      return { model, commands: [PaintTheme.make({ theme: painted(model) })] }
    case 'Painted':
      return { model: { ...model, shown: message.theme }, commands: [] }
    case 'Saved':
      return saveNext(model)
    case 'Failed':
      return saveNext({ ...model, notice: message.message })
  }
}

/** `web.theme` now, and again after every settings change from any client (the CLI, an agent, another page). */
const installationTheme: Stream.Stream<ThemeMessage, never, KernelClient> = Stream.unwrap(
  loadChunk(() => import('@maocode/config/contracts')).pipe(
    Effect.flatMap(contracts =>
      KernelClient.use(client => {
        const read = client.invoke(contracts.configGet, { key: themeKey }).pipe(
          Effect.map(result => Option.flatMap(Option.fromNullishOr(result.settings[0]?.value), PageTheme.decode)),
          Effect.catch(() => Effect.succeed(Option.none<WebTheme>())),
        )
        return Effect.succeed(
          Stream.concat(Stream.make(undefined), client.stream(contracts.configChanges, {})).pipe(
            Stream.mapEffect(() => read),
            Stream.flatMap(theme => Option.match(theme, { onNone: () => Stream.empty, onSome: found => Stream.make(ThemeMessage.Loaded({ theme: found })) })),
          ),
        )
      }),
    ),
  ),
).pipe(Stream.catch(() => Stream.empty))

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
  static readonly layer = SaveTheme.layer
  static readonly init = init
  static readonly update = update
  static readonly subscriptions = subscriptions
}
