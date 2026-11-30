import { Schema } from 'effect'

/**
 * The model changes behind the empty views' one next action (VISION §2.15), as data: `usage-body.ts`, `traces-body.ts` and
 * `plugins-body.ts` emit an OutMessage, and `main.ts` places these handlers on them. They are structural and named here,
 * outside the shell's own composition, so a test proves the change without booting the page.
 */

/** The request the shell's subscription turns into a layout command: an empty thread id is the new-thread page. */
export const ThreadPanelRequest = Schema.Struct({ threadId: Schema.String, title: Schema.String, newTab: Schema.Boolean, panel: Schema.String })

/**
 * What the empty new-thread page draws for setup: the card, one line naming the command only the host can run, or
 * nothing. `served` says this page came from `mao serve`; `remote` says it came from another machine.
 */
export interface OnboardingGate {
  readonly threadId: string
  readonly served: boolean
  readonly remote: boolean
}

/** The hosts a browser resolves to the machine it runs on; every other origin is another machine reaching in. */
const loopbackHostnames: ReadonlyArray<string> = ['127.0.0.1', 'localhost', '[::1]', '::1']
const isLoopback = (hostname: string) => loopbackHostnames.includes(hostname) || hostname.endsWith('.localhost')

export interface EmptyActionPage {
  readonly threadPanelRequest: { readonly threadId: string; readonly title: string; readonly newTab: boolean; readonly panel: string } | null
  readonly settings: { readonly isOpen: boolean }
}

/** What an empty view's one action does to the shell model. */
export class EmptyActions {
  /** "Start a thread": the focused tab shows the new-thread page, and Settings closes over it instead of covering it. */
  static readonly startThreadPage = <Page extends EmptyActionPage>(model: Page) => ({
    ...model,
    threadPanelRequest: { threadId: '', title: '', newTab: false, panel: '' },
    settings: { ...model.settings, isOpen: false },
  })

  /** "Install a plugin": the plugin manager's Install form opens, which is what loads a plugin version in the first place. */
  static readonly openPluginInstall = <Page extends { readonly pluginManager: { readonly installOpen: boolean } }>(model: Page) => ({
    ...model,
    pluginManager: { ...model.pluginManager, installOpen: true },
  })

  /**
   * Whether this page reached the installation over the network: `mao serve` marks every page it answers, and the
   * served page's own origin says whether that server is this machine — the login link `mao serve` prints names
   * 127.0.0.1, while a LAN or tailnet bind is another machine's browser. `entry.ts` sets the page's flag from this.
   */
  static readonly remoteView = (options: { readonly served: boolean; readonly hostname: string }) => options.served && !isLoopback(options.hostname)

  /**
   * What the empty page draws for setup. The first-run checklist belongs to the machine that runs the installation:
   * its steps (`Trust this project`, `Connect a model`) are that machine's own shell work, so a page served on
   * 127.0.0.1 keeps the card (the documented way in, quickstart) and a page reached from another machine gets one line
   * naming `mao setup` on the host instead (QA remote #6).
   */
  static readonly setupPrompt = (options: OnboardingGate): 'card' | 'host' | 'none' => {
    if (options.threadId !== '') return 'none'
    return options.served && options.remote ? 'host' : 'card'
  }

  /** Whether the empty page draws the first-run checklist. */
  static readonly showsOnboarding = (options: OnboardingGate) => EmptyActions.setupPrompt(options) === 'card'
}
