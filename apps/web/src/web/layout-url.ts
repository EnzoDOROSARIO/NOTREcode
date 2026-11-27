import type { Layout, LayoutDocument, Panel } from '@maocode/docklayout'
import { type UrlPatch } from './ui/url.ts'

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
 * A link's state applied to a restored layout: `?thread=` focuses a tab already showing that thread or opens one for
 * it, `?panel=` focuses a named tab (a shared link's hint, since panel ids are per device). A returned document is a
 * copy; the same document comes back untouched when the URL names neither.
 */
export const applyThreadUrl = (document: LayoutDocument, search: string): LayoutDocument => {
  const params = new URLSearchParams(search)
  const threadId = params.get('thread') ?? ''
  const panelId = params.get('panel') ?? ''
  if (threadId === '' && panelId === '') return document
  if (threadId !== '') {
    const open = Object.values(document.layout.panels).find(panel => panel.kind === 'thread' && threadOf(panel) === threadId)
    if (open !== undefined) return focusPanel(document, open.id)
    const opened = openThreadTab(document, threadId, panelId)
    return opened === undefined ? document : focusPanel(opened.document, opened.panel)
  }
  return document.layout.panels[panelId] === undefined ? document : focusPanel(document, panelId)
}

/**
 * What the address bar should carry for a layout: the focused thread (none on the new-thread page) and its panel id,
 * which a reload or a shared link reads back through `applyThreadUrl`.
 */
export const threadUrlPatch = (document: LayoutDocument): UrlPatch => {
  const layout = document.layout
  const focusedId = layout.active === null ? undefined : layout.groups[layout.active]?.active
  const panel = focusedId === undefined ? undefined : layout.panels[focusedId]
  if (panel === undefined) return { thread: null, panel: null }
  const threadId = panel.kind === 'thread' ? threadOf(panel) : ''
  return { thread: threadId === '' ? null : threadId, panel: panel.id }
}
