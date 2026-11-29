import { Component } from '@effect/ui'
import type { Html } from '@effect/ui/html'
import { orderContributions, slotItemKey } from '@maocode/docklayout'
import { IslandParams } from '@maocode/web-plugin'
import { Layer } from 'effect'
import { registry } from '../layout.ts'
import { pluginIslands } from './plugin-module.ts'

/**
 * A named slot drawn by an Effect UI view (`timeline.card:<tool>`, `timeline.tool.meta`, `timeline.turn.footer`): each
 * contributed item, in its declared order, is the Effect UI component its v2 module answered with, drawn as a child of
 * the view (a second root inside the first would never get its clicks), with the slot input handed over as
 * `IslandParams`. A v1 Foldkit body has no Effect UI component, so it says how to get it back instead of leaving a gap
 * (`plans/30-effect-ui.md`, phase 2b moved the first-party ones).
 */

class V1SlotBody extends Error {
  override readonly name = 'V1SlotBody'
}

/** One lazy child per item and input: the component loads once, and its input is its own. */
const children = new Map<string, ReturnType<typeof childOf>>()

const childOf = (slot: string, id: string, params: Readonly<Record<string, string>>) =>
  Component.lazy(`Slot:${id}`, () =>
    registry.load(slotItemKey({ slot, id })).then(() => {
      const island = pluginIslands.of(id)
      if (island === undefined) throw new V1SlotBody(id)
      return island.component.pipe(Component.provide([Layer.succeed(IslandParams, IslandParams.of(params))]))
    }),
  )

const cachedChild = (slot: string, id: string, params: Readonly<Record<string, string>>) => {
  const key = `${slot}\u0000${id}\u0000${JSON.stringify(params)}`
  const known = children.get(key)
  if (known !== undefined) return known
  const made = childOf(slot, id, params)
  children.set(key, made)
  return made
}

/** The items contributed to `slot`, one keyed host and child each: two rows never share a child, nor its state. */
export const slotItems = <Msg>(h: Html.H<Msg>, options: { readonly slot: string; readonly params: Readonly<Record<string, string>>; readonly key: string }) =>
  orderContributions(registry.slotItems(options.slot)).ordered.map(item =>
    h.div
      .key(`${options.key}:${item.id}`)
      .attr('data-slot-item', item.id)
      .children(
        cachedChild(
          options.slot,
          item.id,
          options.params,
        )(h, {
          key: `${options.key}:${item.id}`,
          props: {},
          fallback: result =>
            result._tag === 'Failure' ? h.span.children(`${item.id} still draws with the plugin UI API v1: update the plugin to show it here.`) : h.span,
        }),
      ),
  )
