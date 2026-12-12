import { contributeUi } from '@notrecode/runtime-contracts/ui'
import { serveUiFolder } from '@notrecode/docklayout/serve-ui'
import { definePlugin, type Contribution, type EachContribution, type Plugin } from '@notrecode/kernel'
import { Context, Effect, FileSystem, Layer, Path, Scope } from 'effect'
import { questionsAsk } from './question-contracts.ts'

/** The services serving a plugin's `ui/` folder needs: the composition that provides `WebUi` builds them. */
export type PlatformServices = FileSystem.FileSystem | Path.Path

/** One slot item the web shell renders from a module in the plugin's `ui/` folder. */
export interface UiModule {
  readonly slot: string
  readonly id: string
  readonly title: string
  /** Path inside the plugin's `ui/` folder, e.g. `ui/question-card.js`. */
  readonly module: string
}

/** What the loop loaded for its views: the slot items its parts back, and where its `ui/` folder is. */
export interface TimelineViews {
  readonly entries: ReadonlyArray<UiModule>
  readonly root: string | undefined
}

/**
 * The UI side of the agent loop, provided by the composition that renders a web shell and absent everywhere else, so a
 * headless runtime (a server, a Durable Object, a CLI) runs a turn with no FileSystem and no Path.
 */
export class WebUi extends Context.Service<
  WebUi,
  {
    /** Every timeline view this plugin serves; the loop keeps the ones whose part it loaded. */
    readonly entries: ReadonlyArray<UiModule>
    /** This plugin's folder, or `undefined` where the profile cannot resolve one (the embedded map answers). */
    readonly root: string | undefined
    /**
     * The views of `loaded`: this plugin's `ui/` folder and its slot items. The composition providing this service built
     * them with its FileSystem, Path and Scope, so the loop calls it from a setup that needs none of them.
     */
    readonly views: (loaded: TimelineViews) => Effect.Effect<ReadonlyArray<Contribution | EachContribution>>
  }
>()('notrecode/agent-loop/WebUi') {}

/**
 * The views the web shell loads for the agent loop: one `ui/` folder server and one `ui.contributions` contribution.
 * Serves the folder, so it needs the FileSystem and Path of whoever builds it (see `webUiPlugin`).
 */
const timelineViews = (
  loaded: TimelineViews,
): Effect.Effect<ReadonlyArray<Contribution | EachContribution>, never, FileSystem.FileSystem | Path.Path | Scope.Scope> =>
  Effect.map(serveUiFolder({ plugin: 'agent-loop', root: loaded.root }), served => [
    served,
    contributeUi({
      plugin: 'agent-loop',
      entries: [
        // The question's timeline row is a bare "Ask": its card under it carries the question, so the row does not say
        // it twice (flat-UI council, round 1). One contribution per plugin: a second `ui-agent-loop` would make every
        // `before`/`after` that names it ambiguous.
        {
          _tag: 'ToolView' as const,
          plugin: 'agent-loop',
          id: 'agent-loop.view.questions.ask',
          tool: questionsAsk.id,
          label: 'Ask',
        },
        // The reminder the loop posts when its runtime context changed: one quiet "Context updated" row, not its raw text.
        {
          _tag: 'SlotItem' as const,
          plugin: 'agent-loop',
          slot: 'timeline.part:agent-loop.context-injection',
          id: 'agent-loop.context-updated',
          title: 'Context updated',
          source: { _tag: 'Island' as const, module: '@notrecode/agent-loop/ui/context-row' },
        },
        ...loaded.entries.map(entry => ({
          _tag: 'SlotItem' as const,
          plugin: 'agent-loop',
          slot: entry.slot,
          id: entry.id,
          title: entry.title,
          source: { _tag: 'Module' as const, path: entry.module },
        })),
      ],
    }),
  ])

/** Every slot item the agent loop serves from its `ui/` folder, whichever part contributed it. */
const uiEntries: ReadonlyArray<UiModule> = [
  { slot: `timeline.card:${questionsAsk.id}`, id: 'questions.card', title: 'Question', module: 'ui/question-card.js' },
  { slot: 'timeline.turn.footer', id: 'turn-summary.footer', title: 'Turn summary', module: 'ui/turn-footer.js' },
  { slot: 'timeline.tool.meta', id: 'turn-summary.tool-meta', title: 'Tool timing', module: 'ui/tool-meta.js' },
]

/**
 * Wraps the agent loop plugin in a composition that renders a web shell: it provides `WebUi`, whose views this folder
 * serves through `platform`'s FileSystem and Path, and keeps the plugin's own setup. The layer builds in the plugin's
 * generation scope, so what it acquires closes with the generation. Without it the loop runs headless.
 */
export const webUiPlugin = <Rest>(plugin: Plugin<Rest | PlatformServices>, platform: Layer.Layer<PlatformServices>): Plugin<Rest> =>
  definePlugin({
    id: plugin.id,
    version: plugin.version,
    operations: plugin.operations ?? [],
    setup: Effect.flatMap(Layer.build(Layer.provideMerge(webUi, platform)), context => Effect.provide(plugin.setup, context)),
  })

/**
 * The views of a composition that loads the loop's parts directly (no `agentLoopPlugin`): what `questions` and
 * `turnSummary` backed, from this plugin's `ui/` folder. Add it to that composition's plugin list.
 */
export const viewsPlugin = (platform: Layer.Layer<PlatformServices>) =>
  definePlugin({
    id: 'agent-loop-views',
    version: '0.1.0',
    setup: Effect.flatMap(Layer.build(Layer.provideMerge(webUi, platform)), context =>
      Effect.flatMap(Effect.service(WebUi).pipe(Effect.provide(context)), web =>
        Effect.map(web.views({ root: web.root, entries: web.entries }), views => views),
      ),
    ),
  })

/** `WebUi` for a composition holding `platform`: its views run with the FileSystem, Path and Scope the layer was built in. */
const webUi = Layer.effect(
  WebUi,
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const scope = yield* Effect.scope
    // This package's own folder, next to `src/`. A `file:` URL from `import.meta.url` always parses, so a bad one is a
    // packaging bug, not a runtime input.
    const root = path.resolve(yield* Effect.orDie(path.fromFileUrl(new URL('..', import.meta.url))))
    const context = Context.make(FileSystem.FileSystem, fileSystem).pipe(Context.add(Path.Path, path), Context.add(Scope.Scope, scope))
    return { entries: uiEntries, root, views: (loaded: TimelineViews) => Effect.provide(timelineViews(loaded), context) }
  }),
)
