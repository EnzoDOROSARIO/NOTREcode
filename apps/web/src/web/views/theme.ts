import { Effect, Option, Queue, Schema, Stream } from 'effect'
import { Command, Subscription } from 'foldkit'
import { defineMessageUnion } from 'foldkit/message'
import { defineView } from 'foldkit/submodel'
import { Bundle } from 'foldkit-bundle'
import { describeError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'
import { PageTheme, themeModes, themeNames, WebTheme } from '../theme.ts'

export const Model = Schema.Struct({
  theme: WebTheme,
  /** Why the choice could not be saved for the installation (it still applies to this page). */
  notice: Schema.String,
  /**
   * One save at a time (two concurrent `config.set` writes race on the file and the older can win): `saving` while one
   * is in flight, `queued` the latest choice made meanwhile. A value read back meanwhile never undoes a newer click.
   */
  saving: Schema.Boolean,
  queued: Schema.NullOr(WebTheme),
  /** What the active profile asks (`theme` in its document); it wins over `web.theme` until the person picks one. */
  profile: Schema.Struct({ mode: Schema.optionalKey(Schema.Literals(themeModes)), name: Schema.optionalKey(Schema.Literals(themeNames)) }),
})
export type Model = typeof Model.Type

export const Message = defineMessageUnion({
  /** The installation's `web.theme` (read at connect and after every config change). */
  Loaded: { theme: WebTheme },
  /** The switch, Settings or the palette picked a scheme, a theme, or both. */
  Chose: { mode: Schema.optionalKey(Schema.Literals(themeModes)), name: Schema.optionalKey(Schema.Literals(themeNames)) },
  /** The active profile's `theme` words (`null`: it asks nothing). */
  ProfileAsked: { theme: Schema.NullOr(Schema.String) },
  SystemChanged: {},
  Painted: {},
  Saved: { theme: WebTheme },
  Failed: { message: Schema.String },
})
export type Message = typeof Message.Type

const themeKey = 'web.theme'

const Paint = Command.define('PaintTheme', {
  args: { theme: WebTheme },
  messages: [Message.Painted],
  execute: ({ theme }) => Effect.sync(() => (PageTheme.apply(theme), Message.Painted())),
})

const Save = Command.define('SaveTheme', {
  args: { theme: WebTheme },
  messages: [Message.Saved, Message.Failed],
  execute: ({ theme }) =>
    Effect.promise(() => import('@maocode/config/contracts')).pipe(
      Effect.flatMap(contracts =>
        KernelClient.use(client => client.invoke(contracts.configSet, { key: themeKey, value: { mode: theme.mode, name: theme.name } })),
      ),
      Effect.as(Message.Saved({ theme })),
      Effect.catch(error =>
        Effect.succeed(
          Message.Failed({
            message: `${describeError(error)} The theme applies to this page only; enable the web built-in (mao plugins enable web) to keep it for every page.`,
          }),
        ),
      ),
    ),
})

/** `web.theme` now, and again after every settings change from any client (the CLI, an agent, another page). */
const installationTheme = (): Stream.Stream<Message, never, KernelClient> =>
  Stream.unwrap(
    Effect.promise(() => import('@maocode/config/contracts')).pipe(
      Effect.flatMap(contracts =>
        KernelClient.use(client => {
          const read = client.invoke(contracts.configGet, { key: themeKey }).pipe(
            Effect.map(result => Option.flatMap(Option.fromNullishOr(result.settings[0]?.value), PageTheme.decode)),
            Effect.catch(() => Effect.succeed(Option.none<WebTheme>())),
          )
          return Effect.succeed(
            Stream.concat(Stream.make(undefined), client.stream(contracts.configChanges, {})).pipe(
              Stream.mapEffect(() => read),
              Stream.flatMap(theme => Option.match(theme, { onNone: () => Stream.empty, onSome: found => Stream.make(Message.Loaded({ theme: found })) })),
            ),
          )
        }),
      ),
    ),
  ).pipe(Stream.catch(() => Stream.empty))

const subscriptions = () =>
  Subscription.make<Model, Message, KernelClient>()(entry => ({
    installation: entry({}, { modelToDependencies: () => ({}), dependenciesToStream: installationTheme }),
    // Following the system: the OS switching to dark repaints at once.
    system: entry(
      { following: Schema.Boolean },
      {
        modelToDependencies: model => ({ following: model.theme.mode === 'system' }),
        dependenciesToStream: ({ following }) =>
          following
            ? Stream.callback<Message>(queue =>
                Effect.gen(function* () {
                  yield* Effect.acquireRelease(
                    Effect.sync(() => PageTheme.onSystemScheme(() => Queue.offerUnsafe(queue, Message.SystemChanged()))),
                    stop => Effect.sync(stop),
                  )
                  return yield* Effect.never
                }),
              )
            : Stream.empty,
      },
    ),
  }))

const same = (a: WebTheme, b: WebTheme) => a.mode === b.mode && a.name === b.name

/** The theme the page paints: the profile's asks over the installation's choice. */
export const painted = (model: Model): WebTheme => ({ mode: model.profile.mode ?? model.theme.mode, name: model.profile.name ?? model.theme.name })

/** The save in flight finished: the choice made meanwhile goes next, if any. */
const saveNext = (model: Model) =>
  model.queued === null ? { model: { ...model, saving: false } } : { model: { ...model, queued: null }, commands: [Save({ theme: model.queued })] }

/**
 * Light, dark or the system's scheme, and the built-in themes: the switch in the rail, Settings and the palette send
 * `Chose`; the page repaints at once and saves `web.theme` for the installation, which repaints every other page.
 */
export const Theme = Bundle.make('Theme', {
  Model,
  Message,
  init: () => {
    const theme = PageTheme.stored()
    return { model: { theme, notice: '', saving: false, queued: null, profile: {} }, commands: [Paint({ theme })] }
  },
  update: (model, message) =>
    Message.match<{ readonly model: Model; readonly commands?: ReadonlyArray<Command.Command<Message, never, KernelClient>> }>(message, {
      Loaded: ({ theme }) =>
        same(theme, model.theme) || model.saving ? { model } : { model: { ...model, theme }, commands: [Paint({ theme: painted({ ...model, theme }) })] },
      // A person's pick wins over the profile's for this page: the switch must not look broken.
      Chose: choice => {
        const theme = { mode: choice.mode ?? model.theme.mode, name: choice.name ?? model.theme.name }
        if (model.saving) return { model: { ...model, theme, notice: '', queued: theme, profile: {} }, commands: [Paint({ theme })] }
        return { model: { ...model, theme, notice: '', saving: true, profile: {} }, commands: [Paint({ theme }), Save({ theme })] }
      },
      ProfileAsked: ({ theme: words }) => {
        const profile = words === null ? {} : PageTheme.fromWords(words)
        const next = { ...model, profile }
        return { model: next, commands: [Paint({ theme: painted(next) })] }
      },
      SystemChanged: () => ({ model, commands: [Paint({ theme: painted(model) })] }),
      Painted: () => ({ model }),
      Saved: () => saveNext(model),
      Failed: ({ message: notice }) => saveNext({ ...model, notice }),
    }),
  view: defineView<Model, Message>(() => null),
  subscriptions,
})
