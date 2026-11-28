import { Schema } from 'effect'

/**
 * The model changes behind the empty views' one next action (VISION §2.15), as data: `usage-body.ts`, `traces-body.ts` and
 * `plugins-body.ts` emit an OutMessage, and `main.ts` places these handlers on them. They are structural and named here,
 * outside the shell's own composition, so a test proves the change without booting the page.
 */

/** The request the shell's subscription turns into a layout command: an empty thread id is the new-thread page. */
export const ThreadPanelRequest = Schema.Struct({ threadId: Schema.String, title: Schema.String, newTab: Schema.Boolean, panel: Schema.String })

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
   * Whether the empty page draws the first-run checklist. Only the page that owns this installation does: `mao serve`
   * answers a browser on another machine, and every step the card lists (`Trust this project`, `Connect a model`) is that
   * machine's own shell work, which a viewer cannot complete (QA remote #6).
   */
  static readonly showsOnboarding = (options: { readonly threadId: string; readonly served: boolean }) => options.threadId === '' && !options.served
}
