import { UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Effect, Layer, Schema } from 'effect'
import { mountIsland } from '../../src/web/effect-ui/island.ts'

/**
 * The island `apps/web/test/hmr.system.test.ts` edits while the page is open, mounted as the shell mounts one so the
 * swap has a root to keep: the test appends `lines.push(…)` to this file and the page must draw the new line with the
 * same instance, its tap count, the page's marker and the composer's draft all still there.
 *
 * Only a test imports it: it is not a plugin's view, so nothing here ships in the page.
 */

const Message = UiSchema.TaggedEnum({ Bumped: {} })
const Events = UiSchema.TaggedEnum({})

/** The lines the island draws; the HMR test appends one, which makes this a component edit and not a reload. */
const lines: Array<string> = ['hmr island']

export const HmrIsland = Html.component({
  name: 'HmrIsland',
  model: Schema.Struct({ taps: Schema.Number }),
  message: Message,
  events: Events,
}).make({
  init: () => ({ taps: 0 }),
  update: { Bumped: $ => $.set({ taps: $.model.taps + 1 }) },
  view: (h, model) =>
    h.div
      .attr('data-hmr-island', String(model.taps))
      .children(
        h.button.attr('type', 'button').on('click', Message.Bumped()).children('tap'),
        h.p.attr('data-hmr-lines', String(lines.length)).children(lines.join(' · ')),
      ),
})

/** The island module's exports, as the page's registry expects them. */
export const events = Events

/**
 * Mounts the island into a fresh element, for the life of the page: this module is served by the dev server, so it can
 * import the page's own mount helper (`src/web/effect-ui/island.ts`) the shell uses.
 */
export const start = (): string => {
  const element = document.createElement('div')
  element.id = 'hmr-island'
  document.body.append(element)
  // `Effect.never` keeps the mount's Scope open: its finalizer unmounts the island, and the page lives on.
  Effect.runFork(
    Effect.scoped(
      mountIsland({ component: HmrIsland, events: Events, props: {}, element, layer: Layer.empty, onEvent: () => undefined }).pipe(
        Effect.andThen(Effect.never),
      ),
    ),
  )
  return element.id
}
