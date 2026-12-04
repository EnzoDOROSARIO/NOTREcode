import type { Layout, Panel } from '@maocode/docklayout/tree'
import type { PageUrlState } from '../url-state.ts'
import type { ThreadPanelModel } from './thread/thread-panel-part.ts'
import type { ShellModel } from './shell-model.ts'
import { ShellLayout, shellKinds } from './shell-layout.ts'

/** What the shell's update, subscriptions and view read from its Model, in one place. */

/** The active tab of the focused group. */
const focusedPanel = (layout: Layout): Panel | undefined => {
  const group = layout.active === null ? undefined : layout.groups[layout.active]
  return group === undefined ? undefined : layout.panels[group.active]
}

const threadPanelsOf = (layout: Layout): ReadonlyArray<Panel> => Object.values(layout.panels).filter(panel => panel.kind === shellKinds.thread)

/** The panel the chrome acts on, if any thread tab is open. */
const currentThread = (model: ShellModel): ThreadPanelModel | undefined => model.threads[model.currentPanel]

const currentThreadId = (model: ShellModel): string => currentThread(model)?.threadView.threadId ?? ''

/** A selector inside the current thread panel: every panel draws the same ids (the composer is `#message-draft`). */
const inCurrent = (model: ShellModel, selector: string): string => (model.currentPanel === '' ? selector : `[data-wb-body="${model.currentPanel}"] ${selector}`)

const openThreadIdsOf = (model: ShellModel): ReadonlyArray<string> =>
  Object.values(model.threads).flatMap(item => (item.threadView.threadId === '' ? [] : [item.threadView.threadId]))

/**
 * Why the live thread panels no longer match the layout (a tab opened, closed, retargeted, or another thread tab
 * focused), as a key that changes with the layout; `''` when they match.
 */
const threadSyncDue = (model: ShellModel): string => {
  const panels = threadPanelsOf(model.panels.layout)
  const focused = focusedPanel(model.panels.layout)
  const stale =
    panels.length !== Object.keys(model.threadSync).length ||
    panels.some(panel => model.threadSync[panel.id] !== ShellLayout.threadOf(panel) || model.threads[panel.id] === undefined) ||
    (focused?.kind === shellKinds.thread && focused.id !== model.currentPanel)
  return stale ? panels.map(panel => `${panel.id}=${ShellLayout.threadOf(panel)}`).join(',') + `@${focused?.id ?? ''}` : ''
}

/**
 * A thread tab's live title. The list comes first: a rename changes it at once, while the live panel only learns the
 * title when its own thread is reloaded (QA #14 kept the old title). Else the panel's, then the tab's.
 */
const panelTitle = (model: ShellModel, panel: Panel): string | undefined => {
  if (panel.kind !== shellKinds.thread) return undefined
  const threadId = ShellLayout.threadOf(panel)
  if (threadId === '') return 'New thread'
  const listed = model.threadTitles.find(thread => thread.threadId === threadId)?.title
  if (listed !== undefined) return listed
  const shown = model.threads[panel.id]?.threadView
  if (shown !== undefined && shown.threadId === threadId && shown.title !== '') return shown.title
  return panel.title
}

/** Whether Settings is showing: its dialog, the layout tab it became ("Open as tab"), or the section a boot address restores. */
const settingsShowing = (model: ShellModel): boolean =>
  model.settings.isOpen ||
  model.settingsOpening ||
  model.settingsRestoring ||
  Object.values(model.panels.layout.panels).some(panel => panel.kind === shellKinds.settings)

/** The place the page shows: the focused thread and tab (with its kind), and the Settings section (`''` when shut). */
export type Place = Pick<PageUrlState, 'thread' | 'panel' | 'view' | 'settings'>

/**
 * The focused thread and panel as the model holds them: a thread a panel just created lives in its view before the
 * layout's params catch up, so the view is the truth here and the params are the fallback.
 */
const focusedUrlState = (model: ShellModel): Pick<PageUrlState, 'thread' | 'panel' | 'view'> => {
  const focused = focusedPanel(model.panels.layout)
  if (focused === undefined) return { thread: '', panel: '', view: '' }
  return { thread: model.threads[focused.id]?.threadView.threadId || ShellLayout.threadOf(focused), panel: focused.id, view: focused.kind }
}

const placeOf = (model: ShellModel): Place => ({ ...focusedUrlState(model), settings: settingsShowing(model) ? model.settingsTab : '' })

/** What the shell's update, subscriptions and view read from its Model. */
export class ShellRead {
  static readonly focusedPanel = focusedPanel
  static readonly threadPanelsOf = threadPanelsOf
  static readonly currentThread = currentThread
  static readonly currentThreadId = currentThreadId
  static readonly inCurrent = inCurrent
  static readonly openThreadIdsOf = openThreadIdsOf
  static readonly threadSyncDue = threadSyncDue
  static readonly panelTitle = panelTitle
  static readonly settingsShowing = settingsShowing
  static readonly focusedUrlState = focusedUrlState
  static readonly placeOf = placeOf
}
