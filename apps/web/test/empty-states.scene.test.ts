import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { LayoutMessage } from '@maocode/docklayout/ui/model'
import { PluginsMessage, ThreadListMessage } from '../src/web/shell/chrome-parts.ts'
import { ShellMessage, type ShellModel } from '../src/web/shell/shell-model.ts'
import { ShellRead } from '../src/web/shell/shell-read.ts'
import { pageCommandId } from '../src/web/ui-control/palette-command.ts'
import { appeared } from './fixtures/appeared.ts'
import { bootModel, bootShell, commandMessages, shellUpdate } from './fixtures/shell-root.ts'
// @vitest-environment happy-dom

/**
 * VISION §2.15: every empty view offers one next action. Each view's own action lives in its component and is clicked
 * by its own test (`usage.effect.test.ts`, `plugins.effect.test.ts`, `traces.effect.test.ts`, `plugins/budgets/test/budgets-ui.effect.test.ts`,
 * `plugins/backlog/test/board-ui.effect.test.ts`, `thread-list.effect.test.ts`); this proves the shell's half: the root draws each view's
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
  it('a plugin island’s Start a thread (Usage, Traces: `RunCommand thread.new`) runs the page’s thread.new with Settings closed', () => {
    const asked = LayoutMessage.BodyEmitted({ instance: 'settings', body: 'slot:settings.sections:usage', event: { _tag: 'RunCommand', command: 'thread.new', input: {} } })
    const next = shell.update(settingsOn('plugins')(onThread(bootModel())), ShellMessage.GotPanelsMessage({ message: asked }))
    // The page's own `thread.new`, as the palette runs it (queued until the actions' chunk is here).
    assert.deepStrictEqual(next.model.pageRun, { id: pageCommandId('thread.new'), input: {} })
    assert.isFalse(next.model.settings.isOpen)
  })

  it.effect('plugins: its host is in Settings, and its Install a plugin opens the manager’s install form', () =>
    Effect.gen(function* () {
      yield* hostIn('plugins', '#plugins-island')
      const next = shell.update(settingsOn('plugins')(bootModel()), ShellMessage.GotPluginsMessage({ message: PluginsMessage.Install() }))
      assert.isTrue(next.model.pluginManager.installOpen)
    }).pipe(Effect.scoped),
  )

  it('an island that wrote state (Settings › Budgets saving one) makes the shell reread the budgets for its header chip', () => {
    const changed = LayoutMessage.BodyEmitted({ instance: 'settings', body: 'slot:settings.sections:budgets', event: { _tag: 'Changed' } })
    const next = shell.update(bootModel(), ShellMessage.GotPanelsMessage({ message: changed }))
    assert.deepStrictEqual(
      next.commands.map(command => command.name),
      ['LoadBudgets'],
    )
  })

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
