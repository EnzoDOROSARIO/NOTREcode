import { Effect, Schema, Stream } from 'effect'
import { Mount } from 'foldkit'
import type { Html, HtmlBuilder } from 'foldkit/html'
import { css } from '../design/css.ts'

/**
 * The thread header's Effect UI islands, hosted in the Foldkit thread panel (`thread-panel.ts`). Each component and the
 * island bridge load lazily with the first thread tab, so the entry chunk carries neither; each reads the tab's thread
 * from the header channel (`thread-header-facts.ts`), which the panel publishes on every draw, and asks the panel for
 * what only the panel can do through a `ThreadHeaderAsk`.
 */

/** What a header island asks its panel for: open another thread and follow its run, or follow a run it started. */
export const ThreadHeaderAsk = Schema.Union([
  Schema.TaggedStruct('OpenThread', { threadId: Schema.String, title: Schema.String, runId: Schema.NullOr(Schema.String) }),
  Schema.TaggedStruct('FollowRun', { runId: Schema.String }),
])
export type ThreadHeaderAsk = typeof ThreadHeaderAsk.Type

/** The host passes the box on: the island's root is the header row's item, not the host. */
const host = css.class({ display: 'contents' })

/** The goal chip (`goal-chip-component.ts`): it asks the panel for nothing. */
const GoalChipIsland = Mount.defineStream('GoalChipIsland', {
  args: { panel: Schema.String },
  messages: [ThreadHeaderAsk],
  execute: input =>
    Stream.unwrap(
      Effect.promise(() => import('../effect-ui/island.ts')).pipe(
        Effect.map(bridge =>
          bridge.IslandBridge.run<{ readonly panel: string }, ThreadHeaderAsk, never>(
            {
              load: () => import('./goal-chip-component.ts').then(chunk => ({ component: chunk.GoalChip, events: Schema.Never })),
              toMessage: event => event,
            },
            { panel: input.panel },
            input.element,
          ),
        ),
      ),
    ),
})

/** The branches sheet (`thread-branches-component.ts`): a branch, a fork or a handoff thread opens in this tab. */
const BranchesIsland = Mount.defineStream('BranchesIsland', {
  args: { panel: Schema.String },
  messages: [ThreadHeaderAsk],
  execute: input =>
    Stream.unwrap(
      Effect.promise(() => import('../effect-ui/island.ts')).pipe(
        Effect.map(bridge =>
          bridge.IslandBridge.run(
            {
              load: () => import('./thread-branches-component.ts').then(chunk => ({ component: chunk.ThreadBranches, events: chunk.ThreadBranchesEvents })),
              toMessage: (event): ThreadHeaderAsk => ({ _tag: 'OpenThread', threadId: event.threadId, title: event.title, runId: event.runId }),
            },
            { panel: input.panel },
            input.element,
          ),
        ),
      ),
    ),
})

/**
 * The context meter in the header, and plan mode above the composer (`thread-context-component.ts`): approving a plan
 * starts the build turn, which the panel's header follows.
 */
const ContextIsland = Mount.defineStream('ContextIsland', {
  args: { panel: Schema.String, part: Schema.Literals(['header', 'composer']) },
  messages: [ThreadHeaderAsk],
  execute: input =>
    Stream.unwrap(
      Effect.promise(() => import('../effect-ui/island.ts')).pipe(
        Effect.map(bridge =>
          bridge.IslandBridge.run(
            {
              load: () => import('./thread-context-component.ts').then(chunk => ({ component: chunk.ThreadContext, events: chunk.ThreadContextEvents })),
              toMessage: (event): ThreadHeaderAsk => ({ _tag: 'FollowRun', runId: event.runId }),
            },
            { panel: input.panel, part: input.part },
            input.element,
          ),
        ),
      ),
    ),
})

interface HostOptions<Message> {
  /** The layout's panel id: the island's channel, and its host's key. */
  readonly panel: string
  readonly h: HtmlBuilder<Message>
  readonly toMessage: (ask: ThreadHeaderAsk) => Message
}

/** The header islands' hosts, each keyed on the panel so a redraw keeps its island (`plans/30-effect-ui.md` §7, trap 12). */
export class ThreadHeaderIslands {
  static readonly goalChip = <Message>(options: HostOptions<Message>): Html =>
    options.h.keyed('span')(
      `goal-chip:${options.panel}`,
      [
        options.h.Class(host),
        options.h.DataAttribute('goal-chip-island', ''),
        options.h.OnMount(Mount.mapMessage(GoalChipIsland({ panel: options.panel }), options.toMessage)),
      ],
      [],
    )

  static readonly branches = <Message>(options: HostOptions<Message>): Html =>
    options.h.keyed('span')(
      `branches:${options.panel}`,
      [
        options.h.Class(host),
        options.h.DataAttribute('branches-island', ''),
        options.h.OnMount(Mount.mapMessage(BranchesIsland({ panel: options.panel }), options.toMessage)),
      ],
      [],
    )

  /** The header's meter is a row item; the plan bar is a block above the composer. */
  static readonly context = <Message>(options: HostOptions<Message> & { readonly part: 'header' | 'composer' }): Html =>
    options.h.keyed(options.part === 'header' ? 'span' : 'div')(
      `context:${options.part}:${options.panel}`,
      [
        options.h.Class(host),
        options.h.DataAttribute('context-island', options.part),
        options.h.OnMount(Mount.mapMessage(ContextIsland({ panel: options.panel, part: options.part }), options.toMessage)),
      ],
      [],
    )
}
