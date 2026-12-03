import { Component, Mount, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Schema } from 'effect'
import { Tips } from './tips.ts'

/** The page's tooltip host (`tips.ts`), a lazy component so the first frame does not carry it. */
export const TipsHost = Html.component({ name: 'TipsHost', model: Schema.Struct({}), message: UiSchema.TaggedEnum({ Placed: {} }) }).make({
  init: $ => $.set({}),
  update: { Placed: $ => $ },
  view: h => h.div.attr('data-shell-tips', '').onMount(Tips({}).pipe(Mount.map(() => Component.noop))),
})
