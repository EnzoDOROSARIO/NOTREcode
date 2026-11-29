import { BrowserHost } from '@effect/ui/html'
import { assert, describe, it } from '@effect/vitest'
import { LayoutStore } from '@maocode/docklayout'
import { createRegistry } from '@maocode/docklayout/ui/body'
import { Effect, Layer, Schema } from 'effect'
import { SceneKernel } from '../../../tooling/ui-scenes/kernel.ts'
import { KernelClient } from '../src/web/kernel-client.ts'
import { App, threadsApplication } from '../src/web/main.ts'
import { pageActions } from '../src/web/shell-actions.ts'
import { ThreadPanelMessage } from '../src/web/shell/thread/thread-panel-part.ts'
import { ThreadViewMessage } from '../src/web/shell/thread/thread-view-part.ts'
import { makeShellRoot } from '../src/web/shell/root.ts'
import { type ShellBodyRequirements, ShellLayout } from '../src/web/shell/shell-layout.ts'
import { ShellMessage, type ShellModel } from '../src/web/shell/shell-model.ts'
import { appeared } from './fixtures/appeared.ts'
import { pageUrl } from './fixtures/url.ts'
// @vitest-environment happy-dom

/**
 * The shell as one Effect UI root (`plans/work/effect-ui-phase4.md` §6), booted on a scene kernel that answers nothing
 * and a layout store that holds nothing yet: the default layout draws the sidebar's thread list and an empty new-thread
 * panel, the palette opens from its own control, and the page commands of `shell-actions.ts` — the messages the Foldkit
 * shell answers today, decoded as the new root's — reach the same branches.
 */

const memoryStore = Layer.succeed(LayoutStore, { load: Effect.succeed(null), save: () => Effect.void })

/**
 * happy-dom has no Popover API, which the ui-kit dialog shows its top layer with: the shim keeps the element's own
 * open state, as a browser's top layer does, and nothing else.
 */
if (!('showPopover' in HTMLElement.prototype)) {
  Object.defineProperties(HTMLElement.prototype, {
    showPopover: {
      value: function (this: HTMLElement) {
        this.setAttribute('data-popover-open', '')
      },
    },
    hidePopover: {
      value: function (this: HTMLElement) {
        this.removeAttribute('data-popover-open')
      },
    },
  })
}

/** Resolves once `holds` is true, checked again on every change the root draws. */
const until = (element: Element, holds: () => boolean) =>
  Effect.callback<void>(resume => {
    if (holds()) return resume(Effect.void)
    const observer = new MutationObserver(() => {
      if (!holds()) return
      observer.disconnect()
      resume(Effect.void)
    })
    observer.observe(element, { subtree: true, childList: true, attributes: true, characterData: true })
    return Effect.sync(() => observer.disconnect())
  })

const decodeMessage = Schema.decodeUnknownSync(ShellMessage)

/** A page command, run as the Foldkit page runs it today, and its messages as the new root's own. */
const commandMessages = (name: string): ReadonlyArray<ShellMessage> => {
  const action = pageActions.find(candidate => candidate.name === name)
  if (action === undefined) throw new Error(`${name} is not a page command`)
  const ran = action.run({ m: App.Message, model: threadsApplication.init(pageUrl()).model, correlationId: '', input: {} })
  if (typeof ran === 'string') throw new Error(ran)
  return ran.map(message => decodeMessage(message))
}

const booted = Effect.gen(function* () {
  const scene = yield* SceneKernel.make({ scene: 'shell-root', fixtures: [] })
  const registry = createRegistry<ShellBodyRequirements>()
  ShellLayout.registerKinds(registry)
  const { ShellRoot } = makeShellRoot({
    registry,
    loadShellActions: Effect.succeed([]),
  })
  const element = yield* Effect.acquireRelease(
    Effect.sync(() => {
      const created = document.createElement('div')
      document.body.append(created)
      return created
    }),
    created => Effect.sync(() => created.remove()),
  )
  const root = yield* BrowserHost.mountEffect(ShellRoot, {}, element, { head: false }).pipe(
    Effect.provide(Layer.mergeAll(memoryStore, Layer.succeed(KernelClient, KernelClient.of(scene.client)))),
  )
  const model = (): ShellModel => {
    const current = root.model()
    if (current === undefined) throw new Error('the shell root has no Model')
    return current
  }
  return { element, root, model }
})

describe('the shell as an Effect UI root', () => {
  it.effect('boots on the default layout: the sidebar thread list, an empty new-thread panel and the app controls', () =>
    Effect.gen(function* () {
      const page = yield* booted
      yield* appeared(page.element, '[data-threads-panel] #thread-list-island')
      yield* appeared(page.element, '[data-thread-panel=""][data-thread-empty="true"]')
      assert.strictEqual((yield* appeared(page.element, '#thread-title')).textContent, '')
      yield* appeared(page.element, '[data-composer-island] #message-draft')
      yield* appeared(page.element, '[data-rail-foot] #open-settings')
      yield* appeared(page.element, '[data-rail-foot] #connection[data-status="connecting"]')
      assert.strictEqual(page.model().currentPanel, 'p1')
    }).pipe(Effect.scoped),
  )

  it.effect('opens the palette from its control, with the palette body inside', () =>
    Effect.gen(function* () {
      const page = yield* booted
      const commands = yield* appeared(page.element, '#open-palette')
      assert.instanceOf(commands, HTMLElement)
      commands.click()
      yield* appeared(page.element, '#palette[role="dialog"] #palette-island #palette-input')
      assert.isTrue(page.model().palette.open)
    }).pipe(Effect.scoped),
  )

  it.effect("answers shell-actions' page commands in the branches the Foldkit shell answered", () =>
    Effect.gen(function* () {
      const page = yield* booted
      yield* appeared(page.element, '#thread-title')

      for (const message of commandMessages('settings.open')) page.root.send(message)
      yield* appeared(page.element, 'dialog#settings')
      assert.isTrue(page.model().settings.isOpen)
      page.root.send(ShellMessage.GotSettingsMessage({ message: { _tag: 'RequestedClose' } }))

      for (const message of commandMessages('picker.open')) page.root.send(message)
      yield* appeared(page.element, '#model-picker-layer #picker-search')
      assert.isTrue(page.model().picker.open)
      page.root.send(ShellMessage.ClosedPicker())

      page.root.send(ShellMessage.RequestedThreadPanel({ request: { threadId: 'tA', title: 'Fix login', newTab: false, panel: '' } }))
      yield* appeared(page.element, '[data-thread-panel="tA"]')
      for (const message of commandMessages('thread.new')) page.root.send(message)
      yield* appeared(page.element, '[data-thread-panel=""][data-thread-empty="true"]')
      assert.strictEqual(page.model().threads[page.model().currentPanel]?.threadView.threadId, '')
    }).pipe(Effect.scoped),
  )

  it.effect('keeps two thread tabs’ drafts apart (Writing plugins 7)', () =>
    Effect.gen(function* () {
      const page = yield* booted
      yield* appeared(page.element, '#thread-title')
      page.root.send(ShellMessage.RequestedThreadPanel({ request: { threadId: '', title: '', newTab: true, panel: '' } }))
      yield* until(page.element, () => Object.keys(page.model().threads).length === 2)
      const tabs = Object.keys(page.model().threads)
      assert.lengthOf(tabs, 2, 'two thread tabs, each with its own live panel')
      const [first, second] = tabs
      assert.isDefined(first)
      assert.isDefined(second)
      if (first === undefined || second === undefined) return
      const typed = (panel: string, value: string) =>
        ShellMessage.GotThreadsMessage({ key: panel, message: ThreadPanelMessage.GotThreadViewMessage({ message: ThreadViewMessage.UpdatedDraft({ value }) }) })
      page.root.send(typed(first, 'first draft'))
      page.root.send(typed(second, 'second draft'))
      assert.strictEqual(page.model().threads[first]?.threadView.draft, 'first draft')
      assert.strictEqual(page.model().threads[second]?.threadView.draft, 'second draft')
      page.root.send(typed(first, 'first draft, edited'))
      assert.strictEqual(page.model().threads[second]?.threadView.draft, 'second draft', 'editing one tab leaves the other alone')
    }).pipe(Effect.scoped),
  )
})
