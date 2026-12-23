// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { keepRowFocus } from '../src/ui/row-focus.ts'

/** A list with an Earlier and a Pinned section, one row in Earlier, and a field outside the list. */
const drawn = Effect.acquireRelease(
  Effect.sync(() => {
    const row = '<li data-thread="a"><button id="select-a"></button><button id="row-actions-a"></button></li>'
    document.body.innerHTML = `<div id="list"><ul id="pinned"></ul><ul id="earlier">${row}</ul></div><input id="elsewhere">`
    const at = (id: string) => {
      const element = document.getElementById(id)
      if (element === null) throw new Error(`no #${id}`)
      return element
    }
    keepRowFocus(at('list'))
    const drawIn = (section: string) => at(section).insertAdjacentHTML('beforeend', row)
    const remove = (section: string) => at(section).querySelector('li')?.remove()

    return {
      focus: (id: string) => at(id).focus(),
      blur: (id: string) => at(id).blur(),
      drawIn,
      remove,
      /** One render draws the row in its new section, then takes it off the old one. */
      move: () => {
        drawIn('pinned')
        remove('earlier')
      },
    }
  }),
  () => Effect.sync(() => document.body.replaceChildren()),
)

/** What holds the focus once the list's observers have run: this one is the last to hear of a change to the list. */
const focused = Effect.callback<string>(resume => {
  const list = document.getElementById('list')
  if (list === null) throw new Error('no #list')
  const last = new MutationObserver(() => {
    last.disconnect()
    resume(Effect.succeed(document.activeElement?.id ?? ''))
  })
  last.observe(list, { childList: true })
  list.append(document.createComment('settled'))
})

describe('the focus of a row that moves', () => {
  it.effect("follows the row's control to its new section", () =>
    Effect.gen(function* () {
      const list = yield* drawn
      for (const id of ['row-actions-a', 'select-a']) {
        list.focus(id)
        list.move()
        assert.strictEqual(yield* focused, id)
        list.remove('pinned')
        list.drawIn('earlier')
        assert.strictEqual(yield* focused, id, 'and back')
      }
    }),
  )

  it.effect('stays where it went: a field elsewhere, or nowhere after a press on the page', () =>
    Effect.gen(function* () {
      const list = yield* drawn
      list.focus('row-actions-a')
      list.focus('elsewhere')
      list.move()
      assert.strictEqual(yield* focused, 'elsewhere')

      list.focus('row-actions-a')
      list.blur('row-actions-a')
      assert.strictEqual(yield* focused, '')
      list.remove('pinned')
      list.drawIn('earlier')
      assert.strictEqual(yield* focused, '')
    }),
  )

  it.effect('is not taken from what focused itself as the row moved', () =>
    Effect.gen(function* () {
      const list = yield* drawn
      list.focus('row-actions-a')
      list.move()
      list.focus('elsewhere')
      assert.strictEqual(yield* focused, 'elsewhere')
    }),
  )

  it.effect('is not taken by a row that left the list, nor when that row comes back later', () =>
    Effect.gen(function* () {
      const list = yield* drawn
      list.focus('row-actions-a')
      list.remove('earlier')
      assert.strictEqual(yield* focused, '')
      list.drawIn('pinned')
      assert.strictEqual(yield* focused, '')
    }),
  )
})
