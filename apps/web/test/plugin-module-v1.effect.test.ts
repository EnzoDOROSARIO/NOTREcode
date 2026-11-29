// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { Effect, Layer, Option, Schema } from 'effect'
import { mountIsland } from '../src/web/effect-ui/island.ts'
import { hostV1, v1Api } from '../src/web/effect-ui/v1-host.ts'
import { appeared } from './fixtures/appeared.ts'

/**
 * The deprecation window for v1 plugin modules (`plans/work/effect-ui-phase4.md` §2): a module that only answers
 * `api.hosted({...})` — no `api.version` check, no Effect UI — still draws inside an Effect UI page, through the v1
 * host, and its own messages still update it.
 */

/** A v1-only module, as a third-party plugin built before the plugin UI API v2 wrote it. */
const v1OnlyModule = (api: ReturnType<typeof v1Api>) => {
  const State = api.Schema.Struct({ count: api.Schema.Number })
  const Message = api.defineMessageUnion({ Pressed: {} })
  const view = api.defineView<typeof State.Type, typeof Message.Type, {}>((state, _input, h) =>
    h.button([h.Id('legacy-press'), h.OnClick(Message.Pressed())], [`Pressed ${state.count}`]),
  )
  return api.hosted({
    State,
    Message,
    Input: api.Schema.Struct({}),
    init: () => ({ count: 0 }),
    update: state => ({ model: { count: state.count + 1 } }),
    render: o => o.h.submodel({ slotId: o.slotId, view, model: o.state, viewInputs: o.input, toParentMessage: o.wrap }),
  })
}

describe('the v1 plugin UI host', () => {
  it.live('draws a v1-only module inside an Effect UI root, and its own messages update it', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const api = v1Api({ Schema, Effect, Option, invoke: () => Effect.succeed(null), toast: () => undefined })
        const island = hostV1(v1OnlyModule(api))
        const element = document.createElement('div')
        document.body.append(element)
        yield* mountIsland({
          component: island.component,
          events: island.events,
          props: { input: {}, slotId: 'legacy' },
          element,
          layer: Layer.empty,
          onEvent: () => undefined,
        })
        const button = yield* appeared(element, '#legacy-press', 'Pressed 0')
        assert.isNotNull(element.querySelector('[data-v1-body="legacy"]'))
        button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
        yield* appeared(element, '#legacy-press', 'Pressed 1')
      }),
    ),
  )
})
