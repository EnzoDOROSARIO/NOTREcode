import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { BacklogMessage, BudgetsMessage, PluginsMessage, ThreadListMessage, TracesMessage, UsageMessage } from '../src/web/shell/chrome-parts.ts'
import { ShellMessage, type ShellModel } from '../src/web/shell/shell-model.ts'
import { ShellRead } from '../src/web/shell/shell-read.ts'
import { appeared } from './fixtures/appeared.ts'
import { bootModel, bootShell, commandMessages, shellUpdate, until } from './fixtures/shell-root.ts'
// @vitest-environment happy-dom

/**
 * VISION §2.15: every empty view offers one next action. Each view's own action lives in its component and is clicked
 * by its own test (`usage.effect.test.ts`, `plugins.effect.test.ts`, `traces.effect.test.ts`, `budgets.effect.test.ts`,
 * `backlog.effect.test.ts`, `thread-list.effect.test.ts`); this proves the shell's half: the root draws each view's
 * host, and the event the view emits reaches the branch that acts on it.
 */

const shell = shellUpdate()

/** The page with a thread shown in its focused tab, so a "Start a thread" has a tab to take to the new-thread page. */
const onThread = (model: ShellModel) =>
  shell.update(model, ShellMessage.GotThreadListMessage({ message: ThreadListMessage.Selected({ threadId: 't1', title: 'One', newTab: false }) })).model

/** The thread the focused tab shows: `''` is the new-thread page. */
const shown = (model: ShellModel) => ShellRead.currentThread(model)?.threadView.threadId

/** These hosts are the Settings dialog's (`web.settingsOpensIn: overlay`); a tab is the default. */
const overlay = ShellMessage.ReceivedSettingsPlacement({ opensIn: 'overlay' })

const settingsOn = (section: string) => (model: ShellModel) =>
  commandMessages('settings.section', model, { section }).reduce((current, message) => shell.update(current, message).model, shell.update(model, overlay).model)

/** Boots the root, opens Settings on `section` and waits for its host. */
const hostIn = (section: string, selector: string) =>
  Effect.gen(function* () {
    const page = yield* bootShell()
    yield* appeared(page.element, '#thread-title')
    page.root.send(overlay)
    for (const message of commandMessages('settings.section', page.model(), { section })) page.root.send(message)
    return yield* appeared(page.element, `dialog#settings ${selector}`)
  })

describe('web: every empty view offers one next action, and the shell answers it', () => {
  it.effect('usage: its host is in Settings, and its Start a thread opens the new-thread page with Settings closed', () =>
    Effect.gen(function* () {
      yield* hostIn('usage', '#usage-island')
      const next = shell.update(settingsOn('usage')(onThread(bootModel())), ShellMessage.GotUsageMessage({ message: UsageMessage.StartThread() }))
      assert.strictEqual(shown(next.model), '', 'the focused tab shows the new-thread page')
      assert.isFalse(next.model.settings.isOpen)
    }).pipe(Effect.scoped),
  )

  it.effect('plugins: its host is in Settings, and its Install a plugin opens the manager’s install form', () =>
    Effect.gen(function* () {
      yield* hostIn('plugins', '#plugins-island')
      const next = shell.update(settingsOn('plugins')(bootModel()), ShellMessage.GotPluginsMessage({ message: PluginsMessage.Install() }))
      assert.isTrue(next.model.pluginManager.installOpen)
    }).pipe(Effect.scoped),
  )

  it.effect('traces: its host is in Settings, and its Start a thread opens the new-thread page with Settings closed', () =>
    Effect.gen(function* () {
      yield* hostIn('traces', '#traces-island')
      const next = shell.update(settingsOn('traces')(onThread(bootModel())), ShellMessage.GotTracesMessage({ message: TracesMessage.StartThread() }))
      assert.strictEqual(shown(next.model), '', 'the focused tab shows the new-thread page')
      assert.isFalse(next.model.settings.isOpen)
    }).pipe(Effect.scoped),
  )

  it.effect('budgets: its host is in Settings, and its writes make the shell reread the budgets for its header chip', () =>
    Effect.gen(function* () {
      yield* hostIn('budgets', '#budgets-island')
      const next = shell.update(bootModel(), ShellMessage.GotBudgetsMessage({ message: BudgetsMessage.Changed() }))
      assert.deepStrictEqual(
        next.commands.map(command => command.name),
        ['LoadBudgets'],
      )
    }).pipe(Effect.scoped),
  )

  it.effect('the backlog board: the page draws its host while open, and closed it leaves the host hidden', () =>
    Effect.gen(function* () {
      const page = yield* bootShell()
      yield* appeared(page.element, '#thread-title')
      page.root.send(ShellMessage.GotBacklogMessage({ message: BacklogMessage.Opened() }))
      yield* until(page.element, () => page.element.querySelector('#backlog-island:not([hidden])') !== null)
      page.root.send(ShellMessage.GotBacklogMessage({ message: BacklogMessage.Closed() }))
      // A host left `hidden` around the open board kept it off the screen: closed, the host alone is left, hidden.
      yield* until(page.element, () => page.element.querySelector('#backlog-island[hidden]') !== null)
      assert.isFalse(page.model().backlog.open)
    }).pipe(Effect.scoped),
  )

  it.effect('the thread list: the root draws its host, and its Start a thread opens the new-thread page', () =>
    Effect.gen(function* () {
      const page = yield* bootShell()
      yield* appeared(page.element, '[data-threads-panel] #thread-list-island')
      const before = onThread(bootModel())
      assert.strictEqual(shown(before), 't1')
      const next = shell.update(before, ShellMessage.GotThreadListMessage({ message: ThreadListMessage.StartedNew() }))
      assert.strictEqual(shown(next.model), '', 'the focused tab shows the new-thread page')
    }).pipe(Effect.scoped),
  )
})
