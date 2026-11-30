import { assert, describe, it } from '@effect/vitest'
import { EmptyActions } from '../src/web/empty-actions.ts'
import { PluginsMessage, TracesMessage, UsageMessage } from '../src/web/shell/chrome-parts.ts'

/**
 * VISION §2.15, the shell half. `empty-states.scene.test.ts` proves the root draws each empty view's host and its event reaches the shell's branch;
 * this proves what the shell does with it: the new-thread page on the focused tab (Settings closing over it) for Usage
 * and Traces, the plugin manager's Install form for Plugins. Each page below is the shell's shape around those fields,
 * so the test needs no browser.
 */
interface ShellPage {
  readonly status: string
  readonly threadPanelRequest: { readonly threadId: string; readonly title: string; readonly newTab: boolean; readonly panel: string } | null
  readonly settings: { readonly isOpen: boolean; readonly tab: string }
  readonly pluginManager: { readonly installOpen: boolean; readonly query: string }
}

const page = (): ShellPage => ({
  status: 'connected',
  threadPanelRequest: null,
  settings: { isOpen: true, tab: 'usage' },
  pluginManager: { installOpen: false, query: '' },
})

describe('web: an empty view’s next action reaches the shell', () => {
  it('Start a thread from an empty Usage or Traces shows the new-thread page and closes Settings over it', () => {
    // Both sections emit `StartThread`; the shell places the same handler on each.
    assert.strictEqual(UsageMessage.StartThread()._tag, 'StartThread')
    assert.strictEqual(TracesMessage.StartThread()._tag, 'StartThread')
    const next = EmptyActions.startThreadPage(page())
    assert.deepStrictEqual(next.threadPanelRequest, { threadId: '', title: '', newTab: false, panel: '' }, 'the focused tab shows the new-thread page')
    assert.isFalse(next.settings.isOpen, 'Settings closes instead of covering the page it opened')
  })

  it('the first-run checklist belongs to the machine that runs the installation, never to a remote view', () => {
    // A page another machine reaches answers a browser that is not at the installation, and every step the card lists
    // (`Trust this project`, `Connect a model`) is that machine's own shell work: QA remote #6 found both screenshots
    // showing the wizard instead of the thread the visitor came to read. `mao serve` on 127.0.0.1 is the guest's own
    // page and keeps the card (`onboarding-served-gate.test.ts`).
    assert.isTrue(EmptyActions.showsOnboarding({ threadId: '', served: true, remote: false }), 'the link `mao serve` prints is this machine’s own page')
    assert.isFalse(EmptyActions.showsOnboarding({ threadId: '', served: true, remote: true }), 'a remote view gets the line naming the host, not the checklist')
    assert.isTrue(EmptyActions.showsOnboarding({ threadId: '', served: false, remote: false }), 'the dev page runs this installation and keeps it')
    assert.isFalse(EmptyActions.showsOnboarding({ threadId: 't1', served: false, remote: false }), 'a thread page has its own timeline instead')
  })

  it('Install a plugin from an empty Plugins list opens the plugin manager’s install form', () => {
    assert.strictEqual(PluginsMessage.Install()._tag, 'Install')
    const next = EmptyActions.openPluginInstall(page())
    assert.isTrue(next.pluginManager.installOpen, 'the install form is what turns a version into a loaded plugin')
  })
})
