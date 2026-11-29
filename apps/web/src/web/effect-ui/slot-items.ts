import { Component } from '@effect/ui'
import type { Html } from '@effect/ui/html'
import { orderContributions, slotItemKey } from '@maocode/docklayout'
import { IslandParams } from '@maocode/web-plugin'
import { Layer } from 'effect'
import { pageRegistry as registry } from '../shell/page-registry.ts'

/**
 * A named slot drawn by an Effect UI view (`timeline.card:<tool>`, `timeline.tool.meta`, `timeline.turn.footer`): each
 * contributed item, in its declared order, is the body the page's registry loaded for it (a v1 module's through the v1
 * host), drawn as a child of the view (a second root inside the first would never get its clicks), with the slot input
 * handed over as `IslandParams`.
 */

class SlotItemGone extends Error {
  override readonly name = 'SlotItemGone'
}

/** One lazy child per item and input: the component loads once, and its input is its own. */
const children = new Map<string, ReturnType<typeof childOf>>()

const childOf = (slot: string, id: string, params: Readonly<Record<string, string>>) =>
  Component.lazy(`Slot:${id}`, () =>
    registry.load(slotItemKey({ slot, id })).then(body => {
      if (body === undefined) throw new SlotItemGone(id)
      return body.component.pipe(Component.provide([Layer.succeed(IslandParams, IslandParams.of(params))]))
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
          fallback: result => (result._tag === 'Failure' ? h.span.children(`${item.id} could not load: reload the page, or update the plugin.`) : h.span),
        }),
      ),
  )
