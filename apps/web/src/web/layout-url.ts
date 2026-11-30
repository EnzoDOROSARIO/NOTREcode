import type { Layout, LayoutDocument, Panel } from '@maocode/docklayout'
import type { PageUrlState } from './url-state.ts'

/** The thread a thread panel shows (`''` is the new-thread page). */
const threadOf = (panel: Pick<Panel, 'params'>): string => {
  const threadId = panel.params['threadId']
  return typeof threadId === 'string' ? threadId : ''
}

const groupOf = (layout: Layout, panelId: string) => Object.values(layout.groups).find(group => group.panels.includes(panelId))

/** Shows a panel in its own group and focuses that group, so a link lands on the tab it names. */
const focusPanel = (document: LayoutDocument, panelId: string): LayoutDocument => {
  const group = groupOf(document.layout, panelId)
  if (group === undefined) return document
  return {
    ...document,
    layout: { ...document.layout, active: group.id, groups: { ...document.layout.groups, [group.id]: { ...group, active: panelId } } },
  }
}

/**
 * Opens a thread the layout has no tab for beside the focused tab, minting its id from the layout's own sequence, so
 * the operations that follow (moving, closing) see one ordinary layout.
 */
const openThreadTab = (
  document: LayoutDocument,
  threadId: string,
  nearPanelId: string,
): { readonly document: LayoutDocument; readonly panel: string } | undefined => {
  const layout = document.layout
  const focused = layout.active === null ? undefined : layout.groups[layout.active]
  const near = nearPanelId === '' ? undefined : groupOf(layout, nearPanelId)
  const group = focused ?? near ?? Object.values(layout.groups)[0]
  if (group === undefined) return undefined
  const panelId = `p${layout.seq}`
  const panel: Panel = { id: panelId, kind: 'thread', params: { threadId } }
  return {
    panel: panelId,
    document: {
      ...document,
      layout: {
        ...layout,
        root: layout.root ?? { _tag: 'Leaf', group: group.id },
        active: group.id,
        groups: { ...layout.groups, [group.id]: { ...group, panels: [...group.panels, panelId], active: panelId } },
        panels: { ...layout.panels, [panelId]: panel },
        seq: layout.seq + 1,
      },
    },
  }
}

/**
 * A link's state applied to a restored layout: `thread` focuses a tab already showing that thread — the duplicate its
 * `panel` hint names when the thread is open more than once — or opens one for it, then `panel` focuses a named tab
 * (a shared link's hint, since panel ids are per device) as long as its kind agrees with `view`; otherwise `view` is
 * the kind it lands on. A returned document is a copy; the same document comes back untouched when the URL names none
 * of them, or names a kind this layout does not mount.
 */
export const applyThreadUrl = (document: LayoutDocument, url: Pick<PageUrlState, 'thread' | 'panel' | 'view'>): LayoutDocument => {
  const threadId = url.thread
  const panelId = url.panel
  const view = url.view
  if (threadId === '' && panelId === '' && view === '') return document
  if (threadId !== '') {
    const open = Object.values(document.layout.panels).filter(panel => panel.kind === 'thread' && threadOf(panel) === threadId)
    const hinted = open.find(panel => panel.id === panelId) ?? open[0]
    if (hinted !== undefined) return focusPanel(document, hinted.id)
    const opened = openThreadTab(document, threadId, panelId)
    return opened === undefined ? document : focusPanel(opened.document, opened.panel)
  }
  const named = document.layout.panels[panelId]
  // A thread tab carries no `view`, so the panel id is all such a link can name; any other panel id is the sender's
  // device-specific guess and only stands when this device's tab of that id is the kind the link names.
  if (named !== undefined && (view === '' || named.kind === 'thread' || named.kind === view)) return focusPanel(document, named.id)
  const kindred = view === '' ? undefined : Object.values(document.layout.panels).find(panel => panel.kind === view)
  return kindred === undefined ? document : focusPanel(document, kindred.id)
}
