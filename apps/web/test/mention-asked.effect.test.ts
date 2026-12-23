// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { Effect, Fiber, Queue, Stream } from 'effect'
import { ComposerEditor, defineComposerEditor } from '@notrecode/threads/web/composer-editor'
import { mentionsAsked } from '@notrecode/threads/web/mention-asked'
import { menuPresses } from '@notrecode/threads/web/menu-presses'
import { composerMenuOpens, composerRequest } from '@notrecode/web-plugin/composer-requests'

/**
 * Most messages mention nothing, so the composer's `@` and `/` list (`mention-composer.ts`) loads on the first draft that
 * could ask for it or the first `+` press, not with the field (lazy loading audit 2026-12-19: every thread and new tab
 * fetched it at mount).
 */

/** A composer as the thread view draws it: the menu host, then the form holding the field. */
const composer = (menuId: string, draft = '') =>
  Effect.acquireRelease(
    Effect.sync(() => {
      defineComposerEditor()
      const column = document.createElement('div')
      const host = document.createElement('div')
      host.dataset.menuId = menuId
      const form = document.createElement('form')
      const field = document.createElement(ComposerEditor.tag)
      assert.instanceOf(field, ComposerEditor)
      field.value = draft
      form.append(field)
      column.append(host, form)
      document.body.append(column)
      return { column, host, field }
    }),
    drawn => Effect.sync(() => drawn.column.remove()),
  )

const typed = (field: ComposerEditor, value: string) => {
  field.value = value
  field.dispatchEvent(new Event('input'))
}

/** Whether the list was asked for, once the page had its turns to answer. */
const askedYet = (fiber: Fiber.Fiber<unknown>) =>
  Effect.yieldNow.pipe(Effect.repeat({ times: 9 }), Effect.andThen(Effect.sync(() => fiber.pollUnsafe() !== undefined)))

describe('the composer list loads when a draft first asks for it', () => {
  it.effect('plain words ask for nothing; an @ or a leading / does', () =>
    Effect.gen(function* () {
      for (const asking of ['see @src', '/plan']) {
        const drawn = yield* composer('m-typed')
        const asked = yield* mentionsAsked({ element: drawn.host }).pipe(Effect.forkScoped)
        typed(drawn.field, 'hello there')
        typed(drawn.field, 'a path a/b')
        assert.isFalse(yield* askedYet(asked), 'a draft with no mention leaves the list unloaded')
        typed(drawn.field, asking)
        assert.isTrue(yield* askedYet(asked), `"${asking}" asks for the list`)
        drawn.column.remove()
      }
    }),
  )

  it.effect('a draft restored with a reference asks at once, so its token draws as a reference', () =>
    Effect.gen(function* () {
      const drawn = yield* composer('m-restored', 'ask @agent:vibe')
      const asked = yield* mentionsAsked({ element: drawn.host }).pipe(Effect.forkScoped)
      assert.isTrue(yield* askedYet(asked))
    }),
  )

  it.effect("the + asks for its own composer's list, not another's", () =>
    Effect.gen(function* () {
      const drawn = yield* composer('m-plus')
      const asked = yield* mentionsAsked({ element: drawn.host }).pipe(Effect.forkScoped)
      assert.isFalse(yield* askedYet(asked))
      composerRequest({ _tag: 'OpenCommands', menuId: 'm-other' })
      assert.isFalse(yield* askedYet(asked))
      composerRequest({ _tag: 'OpenCommands', menuId: 'm-plus' })
      assert.isTrue(yield* askedYet(asked))
      // The list that binds once its chunk loads opens for the press that loaded it.
      const opened = yield* Stream.runHead(composerMenuOpens('m-plus')).pipe(Effect.forkScoped)
      assert.isTrue(yield* askedYet(opened), 'the + that asked opens the list it loaded')
    }),
  )

  it.effect('a pane that gains or loses the focus renames its list, and its + still reaches it', () =>
    Effect.gen(function* () {
      const drawn = yield* composer('mentions--p18')
      const heard = yield* Queue.unbounded<string>()
      const names = yield* Queue.unbounded<string>()
      yield* menuPresses(drawn.host, name => Queue.offerUnsafe(names, name)).pipe(
        Stream.runForEach(name => Queue.offer(heard, name)),
        Effect.forkScoped,
      )
      assert.strictEqual(yield* Queue.take(names), 'mentions--p18')
      drawn.host.dataset.menuId = 'mentions'
      assert.strictEqual(yield* Queue.take(names), 'mentions')
      composerRequest({ _tag: 'OpenCommands', menuId: 'mentions' })
      assert.strictEqual(yield* Queue.take(heard), 'mentions')
      // The pane loses the focus: the plain name is another composer's now.
      drawn.host.dataset.menuId = 'mentions--p18'
      assert.strictEqual(yield* Queue.take(names), 'mentions--p18')
      composerRequest({ _tag: 'OpenCommands', menuId: 'mentions--p18' })
      assert.strictEqual(yield* Queue.take(heard), 'mentions--p18')
      composerRequest({ _tag: 'OpenCommands', menuId: 'mentions' })
      yield* Effect.yieldNow
      assert.strictEqual(yield* Queue.size(heard), 0, 'a + in the focused pane opens nothing here')
    }),
  )
})
