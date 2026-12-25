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
  const hidden = new Set(Object.values(Layouts.docksOf(layout)).flatMap(dock => Rail.hiddenOf(dock)))
  const group = lastShownFirst
    .filter(id => layout.panels[id]?.kind === asked.kind && !hidden.has(id))
    .map(groupOf)
    .find(id => id !== undefined && id !== groupToKeepInView)
  const move = asked.openPanel !== undefined && groupToKeepInView !== undefined && groupOf(asked.openPanel) === groupToKeepInView
  if (group !== undefined) return { to: { _tag: 'Center', group }, move }
  return { to: asked.splitFrom === undefined ? { _tag: 'Root', edge: 'right' } : { _tag: 'Edge', group: asked.splitFrom, edge: 'right' }, move }
}
