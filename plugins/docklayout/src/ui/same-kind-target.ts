import { type DropTarget, Layouts, Rail } from '@notrecode/runtime-contracts/layout'
import type { LayoutModel } from './model.ts'

interface SameKindOpen {
  readonly kind: string
  readonly opener: string
  readonly openPanel: string | undefined
  readonly splitFrom: string | undefined
}

interface SameKindPlace {
  readonly to: DropTarget
  readonly move: boolean
}

export const sameKindTarget = (model: LayoutModel, asked: SameKindOpen): SameKindPlace => {
  const { layout } = model
  const groupOf = (panel: string) => Layouts.groupOf(layout, panel)?.id
  const groupToKeepInView = layout.panels[asked.opener]?.kind === asked.kind ? undefined : groupOf(asked.opener)
  const lastShownFirst = [asked.opener, ...model.recent, ...Layouts.panelOrder(layout).map(panel => panel.id)]
  const hidden = Object.values(Layouts.docksOf(layout)).flatMap(Rail.hiddenOf)
  const move = asked.openPanel !== undefined && groupToKeepInView !== undefined && groupOf(asked.openPanel) === groupToKeepInView
  for (const id of lastShownFirst) {
    if (layout.panels[id]?.kind !== asked.kind || hidden.includes(id)) continue
    const group = groupOf(id)
    if (group !== undefined && group !== groupToKeepInView) return { to: { _tag: 'Center', group }, move }
  }
  return { to: asked.splitFrom === undefined ? { _tag: 'Root', edge: 'right' } : { _tag: 'Edge', group: asked.splitFrom, edge: 'right' }, move }
}
