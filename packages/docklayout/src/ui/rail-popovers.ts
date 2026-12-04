import type { Html } from '@effect/ui/html'
import { css } from '@maocode/design'
import type { Group, Panel, RailFolder } from '../layout/schema.ts'
import type { LayoutMessage as Messages, LayoutModel } from './model.ts'
import type { LayoutChild } from './view.ts'

/**
 * What a rail popover holds once open: a folder's name field, views and actions, or the rail `+`'s search and list. A
 * lazy chunk, fetched the first time one opens (`view.ts` draws the popover itself, empty until then), so a page whose
 * rail nobody opens carries none of it.
 */

const styles = {
  field: css.class({
    boxSizing: 'border-box',
    width: '100%',
    minHeight: '32px',
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'sm',
    backgroundColor: 'bg',
    color: 'fg',
    font: 'inherit',
    fontSize: 'sm',
    flex: 'none',
    phone: { minHeight: '44px', fontSize: 'base' },
  }),
  // The part between the field and the foot scrolls: a long list never pushes Organize rail out of the popover.
  grid: css.class({ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 0.5, flex: '1 1 auto', minHeight: 0, overflowY: 'auto' }),
  view: css.class({
    position: 'relative',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: 0.5,
    minHeight: '64px',
    minWidth: 0,
    paddingBlock: 1,
    paddingInline: 0.5,
    borderWidth: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'xs',
    cursor: 'pointer',
    userSelect: 'none',
    touchAction: 'none',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    '&[aria-current="true"]': { backgroundColor: 'bg-active', color: 'fg' },
  }),
  note: css.class({ margin: 0, paddingInline: 0.5, color: 'fg-muted', fontSize: 'sm' }),
  foot: css.class({
    display: 'flex',
    flexDirection: 'column',
    flex: 'none',
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'border',
    paddingTop: 0.5,
  }),
  list: css.class({ display: 'flex', flexDirection: 'column', flex: '1 1 auto', minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain' }),
}

/** What the layout view lends a popover: its builders, its Model, and the look of its own rows. */
/** A kind as the `+` lists it. */
interface ListedKind {
  readonly id: string
  readonly title: string
  readonly newTab?: boolean
  readonly instanceKey?: string
  readonly params?: ReadonlyArray<string>
  readonly opensIn?: string
}

export interface RailPopoverInputs<M, R> {
  readonly h: Html.H<M>
  readonly model: LayoutModel
  readonly wrap: (message: Messages) => M
  /** The layout's Message constructors, lent so this chunk shares no module with the page's first load. */
  readonly messages: typeof Messages
  readonly kinds: ReadonlyArray<ListedKind>
  readonly iconOf: (kind: string | undefined) => string
  readonly titleOf: (panel: Panel) => string
  readonly badgeOf: (panel: Panel) => LayoutChild<M, R>
  readonly menuItem: (options: {
    readonly label: string
    readonly message: Messages
    readonly data: readonly [string, string]
    readonly icon: 'close' | 'layout' | 'folder'
  }) => LayoutChild<M, R>
  readonly classes: { readonly menuItem: string; readonly icon: string; readonly grow: string; readonly railIcon: string; readonly railLabel: string }
}

/** The views a folder shows and its name, as its tile reads them. */
interface FolderShown {
  readonly side: 'left' | 'right'
  readonly group: Group
  readonly folder: RailFolder
  readonly members: ReadonlyArray<Panel>
  /** The name a folder has until renamed: its first view's. */
  readonly fallback: string
  readonly collapsed: boolean
}

/**
 * A folder opened in place (iOS): its name as a field at the top (Enter or leaving it renames), its views in a grid (a
 * click shows one, a press drags it out onto the rail or anywhere else), then Ungroup and Organize rail.
 */
const folderContents = <M, R>(inputs: RailPopoverInputs<M, R>, shown: FolderShown): ReadonlyArray<LayoutChild<M, R>> => {
  const { h, wrap, model, messages: LayoutMessage } = inputs
  const rename = wrap(LayoutMessage.EditedRail({ edit: { _tag: 'RenameFolder', folder: shown.folder.id, name: model.menuText } }))
  return [
    h.input
      .attr('id', `wb-folder-name-${shown.folder.id}`)
      .attr('type', 'text')
      .class(styles.field)
      .attr('aria-label', 'Folder name')
      .attr('placeholder', shown.fallback)
      .attr('data-wb-folder-name', shown.folder.id)
      .value(model.menuText)
      .on('input', ({ value }) => wrap(LayoutMessage.TypedMenuText({ value })))
      .on('blur', rename)
      .on('keydown', key => {
        if (key.key === 'Enter') return rename
        if (key.key === 'Escape') return wrap(LayoutMessage.ToggledMenu({ menu: null }))
        return undefined
      }),
    shown.members.length === 0
      ? h.p.class(styles.note).attr('data-wb-folder-empty', '').children('Drag a rail icon onto this folder to add it.')
      : h.div.class(styles.grid).children(
          shown.members.map(panel =>
            h.button
              .key(panel.id)
              .attr('type', 'button')
              .class(styles.view)
              .attr('data-wb-folder-view', panel.id)
              .attr('aria-current', String(shown.group.active === panel.id && !shown.collapsed))
              .on('pointerdown', pointer =>
                wrap(LayoutMessage.PressedTab({ panel: panel.id, x: pointer.x, y: pointer.y, button: pointer.pointerType === 'mouse' ? pointer.button : 0 })),
              )
              .on('click', wrap(LayoutMessage.ClickedRail({ panel: panel.id })))
              .children(
                h.span
                  .class(inputs.classes.railIcon)
                  .attr('aria-hidden', 'true')
                  .children(h.span.class(inputs.iconOf(panel.kind))),
                h.span.class(inputs.classes.railLabel).children(inputs.titleOf(panel)),
                inputs.badgeOf(panel),
              ),
          ),
        ),
    h.div.class(styles.foot).children(
      inputs.menuItem({
        label: 'Ungroup',
        message: LayoutMessage.EditedRail({ edit: { _tag: 'DeleteFolder', folder: shown.folder.id } }),
        data: ['data-wb-folder-ungroup', shown.folder.id],
        icon: 'close',
      }),
      inputs.menuItem({
        label: 'Organize rail…',
        message: LayoutMessage.RequestedRailOrganize({ side: shown.side }),
        data: ['data-wb-rail-organize', shown.side],
        icon: 'layout',
      }),
    ),
  ]
}

/**
 * What the rail `+` lists: views that open without params, are not on this rail yet and do not ask for the main area,
 * the ones shown most recently first.
 */
const addableKinds = <M, R>(inputs: RailPopoverInputs<M, R>, onRail: ReadonlyArray<string>) => {
  const recent = inputs.model.recent.flatMap(id => inputs.model.layout.panels[id]?.kind ?? [])
  const rank = (id: string) => {
    const at = recent.indexOf(id)
    return at === -1 ? recent.length : at
  }
  return inputs.kinds
    .filter(
      kind =>
        kind.newTab !== true && kind.opensIn !== 'main' && kind.instanceKey === undefined && (kind.params ?? []).length === 0 && !onRail.includes(kind.id),
    )
    .toSorted((a, b) => rank(a.id) - rank(b.id) || a.title.localeCompare(b.title))
}

/**
 * The rail `+` (Raycast's and Arc's compact launcher): a search, every view it can add (recent first) in a list that
 * scrolls, then New folder and Organize rail. A pick opens the view as the rail's last item.
 */
const addContents = <M, R>(
  inputs: RailPopoverInputs<M, R>,
  options: { readonly side: 'left' | 'right'; readonly end: number; readonly onRail: ReadonlyArray<string> },
): ReadonlyArray<LayoutChild<M, R>> => {
  const { h, wrap, model, messages: LayoutMessage } = inputs
  const query = model.menuText.trim().toLowerCase()
  const kinds = addableKinds(inputs, options.onRail).filter(
    kind => query === '' || kind.title.toLowerCase().includes(query) || kind.id.toLowerCase().includes(query),
  )
  // A view open elsewhere (one instance) moves onto the rail: the + adds to the sidebar, it does not only show.
  const openKind = (kind: string) =>
    wrap(LayoutMessage.OpenedPanel({ kind, params: {}, to: { _tag: 'Dock', side: options.side, index: options.end }, move: true }))
  return [
    h.input
      .attr('type', 'search')
      .class(styles.field)
      .attr('aria-label', 'Search views')
      .attr('placeholder', 'Search views')
      .attr('data-wb-rail-add-search', options.side)
      .value(model.menuText)
      .on('input', ({ value }) => wrap(LayoutMessage.TypedMenuText({ value })))
      .on('keydown', key => {
        const first = kinds[0]
        if (key.key === 'Enter' && first !== undefined) return openKind(first.id)
        if (key.key === 'Escape') return wrap(LayoutMessage.ToggledMenu({ menu: null }))
        return undefined
      }),
    h.div
      .attr('role', 'menu')
      .attr('aria-label', 'Views')
      .class(styles.list)
      .children(
        kinds.length === 0
          ? h.p.class(styles.note).children(`No view matches “${model.menuText.trim()}”.`)
          : kinds.map(kind =>
              h.button
                .key(kind.id)
                .attr('type', 'button')
                .attr('role', 'menuitem')
                .class(inputs.classes.menuItem)
                .attr('data-wb-rail-add-kind', kind.id)
                .on('click', openKind(kind.id))
                .children(
                  h.span
                    .class(inputs.classes.icon)
                    .attr('aria-hidden', 'true')
                    .children(h.span.class(inputs.iconOf(kind.id))),
                  h.span.class(inputs.classes.grow).children(kind.title),
                ),
            ),
      ),
    h.div.class(styles.foot).children(
      inputs.menuItem({
        label: 'New folder',
        message: LayoutMessage.EditedRail({ edit: { _tag: 'CreateFolder', side: options.side, name: '' } }),
        data: ['data-wb-rail-new-folder', options.side],
        icon: 'folder',
      }),
      inputs.menuItem({
        label: 'Organize rail…',
        message: LayoutMessage.RequestedRailOrganize({ side: options.side }),
        data: ['data-wb-rail-organize', options.side],
        icon: 'layout',
      }),
    ),
  ]
}

/** The rail popovers' contents, loaded on first open. */
export class RailPopovers {
  static readonly folderContents = folderContents
  static readonly addContents = addContents
}
