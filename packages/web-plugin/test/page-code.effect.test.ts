// @vitest-environment happy-dom
import { Subscription, UiSchema } from '@effect/ui'
import { BrowserHost, Html } from '@effect/ui/html'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Fiber, Schema, Stream } from 'effect'
import { TestClock } from 'effect/testing'
import { PageParts, pageCode } from '../src/page-part.ts'
import { type ToastInput, toasts } from '../src/toast.ts'

/**
 * The shell's root loads code in its own subscriptions and commands, and nothing stands above it: a rejected `import()`
 * there ended the root, and a page whose server was restarting went blank.
 */

const cutOff = () => new TypeError('Failed to fetch dynamically imported module')

/** Lets the rejected promise of the running try reach its fiber: a macrotask, which the test clock does not hold. */
const settled = Effect.promise(() => new Promise<void>(resolve => void setImmediate(resolve)))

/** Every pause between two tries, ended one after the other. */
const spendTries = Effect.gen(function* () {
  yield* settled
  for (const millis of [250, 500, 1_000, 2_000, 4_000]) {
    yield* TestClock.adjust(millis)
    yield* settled
  }
})

/** The toasts shown while the test runs. */
const shownToasts = Effect.gen(function* () {
  const shown: Array<ToastInput> = []
  yield* Effect.acquireRelease(
    Effect.sync(() => toasts.subscribe(toast => shown.push(toast))),
    release => Effect.sync(release),
  )

  return shown
})

/** The server's side of an import: away until `back`, counting how often the code is asked for. */
const server = () => {
  let away = true
  let asked = 0
  return {
    asked: () => asked,
    back: () => {
      away = false
    },
    load: () => {
      asked += 1
      return away ? Promise.reject(cutOff()) : Promise.resolve({ word: 'loaded' })
    },
  }
}

const Heard = UiSchema.TaggedEnum({ Word: { word: Schema.String } })

/** A root that hears a word from code it loads itself, mounted on its own element. */
const mounted = (code: Effect.Effect<{ readonly word: string }>) =>
  Effect.gen(function* () {
    const Root = Html.component({ name: 'Root', model: Schema.String, message: Heard }).make({
      init: $ => $.set('the page'),
      update: { Word: ($, { word }) => $.set(word) },
      subscriptions: () => [Subscription.make('code', Stream.fromEffect(Effect.map(code, loaded => Heard.Word({ word: loaded.word }))))],
      view: (h, model) => h.p.children(model),
    })
    const element = yield* Effect.acquireRelease(
      Effect.sync(() => {
        const created = document.createElement('div')
        document.body.append(created)
        return created
      }),
      created => Effect.sync(() => created.remove()),
    )
    yield* BrowserHost.mountEffect(Root, {}, element, { head: false })

    return element
  })

describe('code the page loads in a subscription', () => {
  it.effect('blanks the page when its rejected import is a defect: what pageCode is for', () =>
    Effect.gen(function* () {
      const element = yield* mounted(Effect.promise(server().load))
      yield* settled
      assert.strictEqual(element.textContent, '')
    }).pipe(Effect.scoped),
  )

  it.effect('keeps the page drawn, says so once with Retry, and arrives when the person asks again', () =>
    Effect.gen(function* () {
      const shown = yield* shownToasts
      const away = server()
      const element = yield* mounted(pageCode(away.load))
      yield* spendTries
      assert.strictEqual(element.textContent, 'the page')
      assert.strictEqual(away.asked(), 6)
      assert.deepStrictEqual(
        shown.map(toast => toast.action?.label),
        ['Retry'],
      )

      away.back()
      yield* PageParts.retry
      yield* settled
      assert.strictEqual(element.textContent, 'loaded')
    }).pipe(Effect.scoped),
  )

  it.effect('says so again, and still waits, when Retry finds the server away', () =>
    Effect.gen(function* () {
      const shown = yield* shownToasts
      const away = server()
      const loading = yield* Effect.forkChild(pageCode(away.load), { startImmediately: true })
      yield* spendTries
      const retrying = yield* Effect.forkChild(PageParts.retry, { startImmediately: true })
      yield* spendTries
      yield* Fiber.join(retrying)
      assert.strictEqual(shown.at(-1)?.action?.label, 'Retry')

      away.back()
      yield* Effect.promise(PageParts.again)
      assert.deepStrictEqual(yield* Fiber.join(loading), { word: 'loaded' })
    }).pipe(Effect.scoped),
  )
})
