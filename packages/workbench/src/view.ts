import { css } from '@maocode/design'
import { Option } from 'effect'
import type { Html, HtmlBuilder } from 'foldkit/html'
import { Mount } from 'foldkit'
import { Effect } from 'effect'
import { defineView } from 'foldkit/submodel'
import { Layouts } from './layout/ops.ts'
import type { Branch, DropTarget, Group, Panel, SplitNode } from './layout/schema.ts'
import { type GroupAction, Message, type Model, type ViewInputs } from './model.ts'
import { orderContributions } from './order.ts'
import { type Params, type Registry, slotItemKey } from './registry.ts'

const styles = {
  root: css.class({
    position: 'relative',
    display: 'flex',
    width: '100%',
    height: '100%',
    minWidth: 0,
    minHeight: 0,
    overflow: 'hidden',
    backgroundColor: 'bg',
    color: 'fg',
    '&[data-gesture="dragging"]': { cursor: 'grabbing', userSelect: 'none' },
    '&[data-gesture="resizing"]': { userSelect: 'none' },
  }),
  branch: css.class({
    display: 'flex',
    flex: '1 1 0px',
    minWidth: 0,
    minHeight: 0,
    '&[data-orientation="column"]': { flexDirection: 'column' },
  }),
  child: css.class({ display: 'flex', minWidth: 0, minHeight: 0 }),
  splitterRow: css.class({
    position: 'relative',
    flex: '0 0 1px',
    backgroundColor: 'border',
    zIndex: 2,
    cursor: 'col-resize',
    outlineOffset: '0px',
    '&::after': { content: '""', position: 'absolute', inset: '0 -4px', touch: { inset: '0 -12px' } },
    '&:hover, &:focus-visible, &[data-active="true"]': { backgroundColor: 'accent' },
  }),
  splitterColumn: css.class({
    position: 'relative',
    flex: '0 0 1px',
    backgroundColor: 'border',
    zIndex: 2,
    cursor: 'row-resize',
    outlineOffset: '0px',
    '&::after': { content: '""', position: 'absolute', inset: '-4px 0', touch: { inset: '-12px 0' } },
    '&:hover, &:focus-visible, &[data-active="true"]': { backgroundColor: 'accent' },
  }),
  group: css.class({
    position: 'relative',
    display: 'flex',
    flexDirection: 'column',
    flex: '1 1 0px',
    minWidth: 0,
    minHeight: 0,
    backgroundColor: 'bg',
    '&[data-floating]': {
      position: 'absolute',
      borderWidth: '1px',
      borderStyle: 'solid',
      borderColor: 'border-strong',
      borderRadius: 'md',
      boxShadow: 'popover',
      zIndex: 10,
      overflow: 'hidden',
    },
    '&[data-maximized]': { position: 'absolute', inset: 0, zIndex: 5 },
  }),
  header: css.class({
    display: 'flex',
    alignItems: 'stretch',
    flex: '0 0 auto',
    minHeight: '32px',
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
    backgroundColor: 'bg-sidebar',
    '[data-floating] > &': { cursor: 'move' },
  }),
  strip: css.class({
    display: 'flex',
    flex: '1 1 auto',
    minWidth: 0,
    overflowX: 'auto',
    overflowY: 'hidden',
    scrollbarWidth: 'none',
    '&::-webkit-scrollbar': { display: 'none' },
  }),
  tab: css.class({
    position: 'relative',
    display: 'flex',
    alignItems: 'center',
    gap: 0.75,
    flex: '0 0 auto',
    maxWidth: '220px',
    minHeight: '32px',
    paddingLeft: 1.5,
    paddingRight: 0.5,
    borderRightWidth: '1px',
    borderRightStyle: 'solid',
    borderRightColor: 'border',
    color: 'fg-muted',
    fontSize: 'sm',
    cursor: 'pointer',
    outlineOffset: '-2px',
    '&:hover': { backgroundColor: 'bg-hover', color: 'fg' },
    '&[aria-selected="true"]': { backgroundColor: 'bg', color: 'fg' },
    '&[data-focused="true"]::before': { content: '""', position: 'absolute', insetInline: 0, top: 0, height: '2px', backgroundColor: 'accent' },
    '&[data-insert="before"]::after': { content: '""', position: 'absolute', left: '-1px', top: 0, bottom: 0, width: '2px', backgroundColor: 'accent' },
    '&[data-insert="after"]::after': { content: '""', position: 'absolute', right: '-1px', top: 0, bottom: 0, width: '2px', backgroundColor: 'accent' },
    touch: { minHeight: '44px' },
  }),
  tabTitle: css.class({ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  icon: css.class({ flex: '0 0 auto', color: 'fg-subtle', fontSize: 'xs' }),
  iconButton: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    flex: '0 0 auto',
    minWidth: '28px',
    minHeight: '28px',
    padding: 0,
    borderWidth: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'sm',
    lineHeight: 'none',
    cursor: 'pointer',
    '&:hover': { backgroundColor: 'bg-hover', color: 'fg' },
    touch: { minWidth: '44px', minHeight: '44px' },
    phone: { minWidth: '44px', minHeight: '44px' },
  }),
  actions: css.class({ position: 'relative', display: 'flex', alignItems: 'center', gap: 0.25, paddingInline: 0.5, flex: '0 0 auto' }),
  menu: css.class({
    position: 'absolute',
    top: '100%',
    right: 0,
    zIndex: 30,
    display: 'flex',
    flexDirection: 'column',
    minWidth: '200px',
    maxHeight: '320px',
    overflowY: 'auto',
    padding: 0.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    boxShadow: 'popover',
  }),
  menuItem: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    minHeight: '32px',
    paddingInline: 1,
    borderWidth: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    fontSize: 'sm',
    textAlign: 'left',
    cursor: 'pointer',
    '&:hover, &:focus-visible': { backgroundColor: 'bg-hover' },
    '&[aria-current="true"]': { color: 'accent-ink' },
    touch: { minHeight: '44px' },
  }),
  body: css.class({ position: 'relative', flex: '1 1 auto', minWidth: 0, minHeight: 0, overflow: 'auto' }),
  overlay: css.class({
    position: 'absolute',
    zIndex: 20,
    pointerEvents: 'none',
    backgroundColor: 'accent-subtle',
    borderWidth: '2px',
    borderStyle: 'solid',
    borderColor: 'accent',
    borderRadius: 'sm',
    opacity: 0.85,
  }),
  ghost: css.class({
    position: 'fixed',
    zIndex: 40,
    pointerEvents: 'none',
    paddingBlock: 0.5,
    paddingInline: 1,
    borderRadius: 'sm',
    backgroundColor: 'bg-inverse',
    color: 'fg-inverse',
    fontSize: 'sm',
    boxShadow: 'popover',
    transform: 'translate(12px, 12px)',
  }),
  placeholder: css.class({ padding: 2, color: 'fg-muted', fontSize: 'sm' }),
  empty: css.class({ display: 'flex', flex: '1 1 auto', alignItems: 'center', justifyContent: 'center', color: 'fg-subtle', fontSize: 'sm' }),
  notice: css.class({
    position: 'absolute',
    left: '8px',
    bottom: '8px',
    zIndex: 50,
    maxWidth: '480px',
    paddingBlock: 0.75,
    paddingInline: 1.25,
    borderRadius: 'md',
    backgroundColor: 'warning-subtle',
    color: 'warning-ink',
    fontSize: 'sm',
  }),
  phone: css.class({ display: 'flex', flexDirection: 'column', width: '100%', height: '100%', minHeight: 0 }),
  switcher: css.class({
    display: 'flex',
    flex: '0 0 auto',
    gap: 0.5,
    padding: 0.5,
    overflowX: 'auto',
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
    backgroundColor: 'bg-sidebar',
    scrollbarWidth: 'none',
  }),
  switch: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 0.75,
    flex: '0 0 auto',
    maxWidth: '60vw',
    minHeight: '44px',
    paddingInline: 1.5,
    borderWidth: 0,
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'sm',
    cursor: 'pointer',
    '&[aria-selected="true"]': { backgroundColor: 'bg', color: 'fg', boxShadow: 'raised' },
  }),
  phoneBody: css.class({ display: 'flex', flexDirection: 'column', flex: '1 1 auto', minHeight: 0, overflow: 'auto' }),
  slot: css.class({ display: 'contents' }),
}

const groupActions: ReadonlyArray<{ readonly action: GroupAction; readonly title: string; readonly floating?: boolean }> = [
  { action: 'splitRight', title: 'Split right' },
  { action: 'splitDown', title: 'Split down' },
  { action: 'float', title: 'Float', floating: false },
  { action: 'dock', title: 'Dock', floating: true },
  { action: 'maximize', title: 'Maximize', floating: false },
  { action: 'close', title: 'Close group' },
]

const pathKey = (path: ReadonlyArray<number>) => path.join('.')

/** Where a dragged tab would be inserted relative to the tab at `position`: before it, after the last tab, or neither. */
const insertionAt = (options: { readonly target: DropTarget | null; readonly group: string; readonly position: number; readonly count: number }) => {
  const target = options.target
  if (target?._tag !== 'Tab' || target.group !== options.group) return undefined
  if (target.index === options.position) return 'before'
  if (target.index === options.count && options.position === options.count - 1) return 'after'
  return undefined
}

/** The half of a group a drop on its edge would give the new group. */
const overlayInsets = { left: '0 50% 0 0', right: '0 0 0 50%', top: '0 0 50% 0', bottom: '50% 0 0 0' } as const

/** The tab a key on a tab moves to, from the strip and the tab's index. */
const tabNeighbours: Readonly<Record<string, (panels: ReadonlyArray<string>, index: number) => string | undefined>> = {
  ArrowRight: (panels, index) => panels[index + 1],
  ArrowLeft: (panels, index) => panels[index - 1],
  Home: panels => panels[0],
  End: panels => panels.at(-1),
}

export const makeView = <R>(registry: Registry<R>) => {
  const ShowBody = Mount.define('WorkbenchShowBody', {
    args: { key: Message.ShownBody.fields.key },
    messages: [Message.ShownBody],
    execute: ({ key }) => Effect.succeed(Message.ShownBody({ key })),
  })

  const titleOf = (panel: Panel) => panel.title ?? registry.kind(panel.kind)?.title ?? panel.kind

  const iconOf = (panel: Panel, h: HtmlBuilder<Message>): Html => {
    const icon = registry.kind(panel.kind)?.icon
    return icon === undefined ? null : h.span([h.Class(styles.icon), h.AriaHidden(true)], [icon(h)])
  }

  /** A hosted body's view, a "loading" line that asks for its code once drawn, or what to do when it failed. */
  const hostedBody = (options: {
    readonly model: Model
    readonly key: string
    readonly instance: string
    readonly input: Params
    readonly h: HtmlBuilder<Message>
  }): Html => {
    const h = options.h
    const body = options.model.loaded.includes(options.key) ? registry.loaded(options.key) : undefined
    const failure = options.model.failed[options.key]
    if (failure !== undefined)
      return h.p(
        [h.Class(styles.placeholder), h.Role('alert')],
        [`This view could not load (${failure}). Reload the page; if it keeps failing, disable the plugin that provides it.`],
      )
    if (body === undefined) return h.p([h.Class(styles.placeholder), h.OnMount(ShowBody({ key: options.key }))], ['Loading…'])
    const stored = options.model.stored[options.instance]
    const state =
      options.model.states[options.instance] ??
      Option.getOrUndefined(stored === undefined ? Option.none() : body.decodeState(stored)) ??
      Option.getOrUndefined(body.init(options.input))
    if (state === undefined)
      return h.p([h.Class(styles.placeholder), h.Role('alert')], ['This view was opened with settings it does not accept. Close it and open it again.'])
    return body.view({
      state,
      input: options.input,
      slotId: `wb-${options.instance}`,
      h,
      wrap: message => Message.GotBodyMessage({ instance: options.instance, body: options.key, input: options.input, message }),
    })
  }

  const panelBody = (model: Model, panel: Panel, inputs: ViewInputs, h: HtmlBuilder<Message>): Html => {
    const kind = registry.kind(panel.kind)
    if (kind === undefined)
      return h.p(
        [h.Class(styles.placeholder), h.Role('alert')],
        [`No plugin provides "${panel.kind}" panels any more. Close this tab, or install the plugin again to get it back.`],
      )
    if (kind.body !== undefined) return hostedBody({ model, key: kind.id, instance: panel.id, input: panel.params, h })
    return inputs.panelView === undefined ? h.p([h.Class(styles.placeholder)], [titleOf(panel)]) : inputs.panelView(panel)
  }

  const tab = (model: Model, group: Group, panel: Panel, h: HtmlBuilder<Message>): Html => {
    const selected = group.active === panel.id
    const target = model.gesture.value === 'dragging' ? model.gesture.context.target : null
    const position = group.panels.indexOf(panel.id)
    const insert = insertionAt({ target, group: group.id, position, count: group.panels.length })
    return h.keyed('div')(
      panel.id,
      [
        h.Role('tab'),
        h.Id(`wb-tab-${panel.id}`),
        h.DataAttribute('wb-tab', panel.id),
        h.Class(styles.tab),
        h.AriaSelected(selected),
        h.DataAttribute('focused', String(selected && model.layout.active === group.id)),
        ...(insert === undefined ? [] : [h.DataAttribute('insert', insert)]),
        h.AriaControls(`wb-panel-${group.id}`),
        h.Tabindex(selected ? 0 : -1),
        h.Title(titleOf(panel)),
        h.OnPointerDown((pointerType, button, _screenX, _screenY, _time, clientX, clientY, _pointerId, target) =>
          target instanceof Element && target.closest('[data-wb-close]') !== null
            ? Option.none()
            : Option.some(Message.PressedTab({ panel: panel.id, x: clientX, y: clientY, button: pointerType === 'mouse' ? button : 0 })),
        ),
        h.OnKeyDownPreventDefault(key => {
          const index = group.panels.indexOf(panel.id)
          const neighbour = tabNeighbours[key]?.(group.panels, index)
          if (neighbour !== undefined) return Option.some(Message.ActivatedTab({ panel: neighbour, focus: true }))
          if (key === 'Delete') return Option.some(Message.ClosedTab({ panel: panel.id }))
          if (key === 'Enter' || key === ' ') return Option.some(Message.ActivatedTab({ panel: panel.id, focus: true }))
          return Option.none()
        }),
      ],
      [
        iconOf(panel, h),
        h.span([h.Class(styles.tabTitle)], [titleOf(panel)]),
        h.button(
          [
            h.Type('button'),
            h.Class(styles.iconButton),
            h.DataAttribute('wb-close', panel.id),
            h.Tabindex(-1),
            h.AriaLabel(`Close ${titleOf(panel)}`),
            h.OnClick(Message.ClosedTab({ panel: panel.id })),
          ],
          ['×'],
        ),
      ],
    )
  }

  const overlayFor = (model: Model, group: Group, h: HtmlBuilder<Message>): ReadonlyArray<Html> => {
    const target = model.gesture.value === 'dragging' ? model.gesture.context.target : null
    if (target === null || target._tag === 'Root' || target._tag === 'Float' || target.group !== group.id || target._tag === 'Tab') return []
    const zone = { inset: target._tag === 'Center' ? '0' : overlayInsets[target.edge] }
    return [h.div([h.Class(styles.overlay), h.DataAttribute('wb-overlay', target._tag === 'Center' ? 'center' : target.edge), h.Style(zone)], [])]
  }

  const groupMenu = (model: Model, group: Group, floating: boolean, h: HtmlBuilder<Message>): ReadonlyArray<Html> => {
    const menuKey = `menu:${group.id}`
    const tabsKey = `tabs:${group.id}`
    const open = model.menu
    const items =
      open === menuKey
        ? groupActions
            .filter(item => item.floating === undefined || item.floating === floating)
            .map(item =>
              h.button(
                [
                  h.Type('button'),
                  h.Role('menuitem'),
                  h.Class(styles.menuItem),
                  h.DataAttribute('wb-action', item.action),
                  h.OnClick(Message.ChoseGroupAction({ group: group.id, action: item.action })),
                ],
                [item.action === 'maximize' && model.layout.maximized === group.id ? 'Restore' : item.title],
              ),
            )
        : open === tabsKey
          ? group.panels.flatMap(id => {
              const panel = model.layout.panels[id]
              return panel === undefined
                ? []
                : [
                    h.button(
                      [
                        h.Type('button'),
                        h.Role('menuitem'),
                        h.Class(styles.menuItem),
                        h.AriaCurrent(group.active === id ? 'true' : 'false'),
                        h.OnClick(Message.ActivatedTab({ panel: id, focus: true })),
                      ],
                      [titleOf(panel)],
                    ),
                  ]
            })
          : []
    return [
      h.button(
        [
          h.Type('button'),
          h.Class(styles.iconButton),
          h.AriaLabel(`All tabs (${group.panels.length})`),
          h.AriaHasPopup('menu'),
          h.AriaExpanded(open === tabsKey),
          h.DataAttribute('wb-tabs-menu', group.id),
          h.OnClick(Message.ToggledMenu({ menu: tabsKey })),
        ],
        ['▾'],
      ),
      h.button(
        [
          h.Type('button'),
          h.Class(styles.iconButton),
          h.AriaLabel('Split right'),
          h.DataAttribute('wb-split', group.id),
          h.OnClick(Message.ChoseGroupAction({ group: group.id, action: 'splitRight' })),
        ],
        ['◫'],
      ),
      h.button(
        [
          h.Type('button'),
          h.Class(styles.iconButton),
          h.AriaLabel('Group actions'),
          h.AriaHasPopup('menu'),
          h.AriaExpanded(open === menuKey),
          h.DataAttribute('wb-menu', group.id),
          h.OnClick(Message.ToggledMenu({ menu: menuKey })),
        ],
        ['⋯'],
      ),
      ...(items.length === 0 ? [] : [h.div([h.Role('menu'), h.Class(styles.menu), h.AriaLabel(open === menuKey ? 'Group actions' : 'All tabs')], items)]),
    ]
  }

  const groupView = (
    model: Model,
    group: Group,
    inputs: ViewInputs,
    h: HtmlBuilder<Message>,
    placement: {
      readonly floating?: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
      readonly maximized?: boolean
    },
  ): Html => {
    const panel = model.layout.panels[group.active]
    const floating = placement.floating
    return h.keyed('section')(
      group.id,
      [
        h.Class(styles.group),
        h.DataAttribute('wb-group', group.id),
        h.DataAttribute('active-group', String(model.layout.active === group.id)),
        ...(floating === undefined
          ? []
          : [
              h.DataAttribute('wb-floating', ''),
              h.Style({ left: `${floating.x * 100}%`, top: `${floating.y * 100}%`, width: `${floating.width * 100}%`, height: `${floating.height * 100}%` }),
            ]),
        ...(placement.maximized === true ? [h.DataAttribute('maximized', '')] : []),
        h.AriaLabel(panel === undefined ? 'Empty group' : `${titleOf(panel)} group`),
        h.OnPointerDown(() => (model.layout.active === group.id ? Option.none() : Option.some(Message.FocusedGroup({ group: group.id })))),
      ],
      [
        h.div(
          [
            h.Class(styles.header),
            ...(floating === undefined
              ? []
              : [
                  h.OnPointerDown((_type, button, _sx, _sy, _t, clientX, clientY, _id, target) =>
                    button === 0 && target instanceof Element && target.closest('[role="tab"], button') === null
                      ? Option.some(Message.PressedFloating({ group: group.id, x: clientX, y: clientY }))
                      : Option.none(),
                  ),
                ]),
          ],
          [
            h.div(
              [h.Role('tablist'), h.Class(styles.strip), h.DataAttribute('wb-tabs', group.id), h.AriaLabel('Tabs'), h.Style({ position: 'relative' })],
              group.panels.flatMap(id => {
                const entry = model.layout.panels[id]
                return entry === undefined ? [] : [tab(model, group, entry, h)]
              }),
            ),
            h.div([h.Class(styles.actions)], groupMenu(model, group, floating !== undefined, h)),
          ],
        ),
        h.div(
          [
            h.Role('tabpanel'),
            h.Id(`wb-panel-${group.id}`),
            h.Class(styles.body),
            h.AriaLabelledBy(`wb-tab-${group.active}`),
            h.DataAttribute('wb-body', group.active),
          ],
          [panel === undefined ? null : panelBody(model, panel, inputs, h), ...overlayFor(model, group, h)],
        ),
      ],
    )
  }

  const splitter = (model: Model, branch: Branch, path: ReadonlyArray<number>, index: number, h: HtmlBuilder<Message>): Html => {
    const before = branch.children[index]?.size ?? 0
    const active = model.gesture.value === 'resizing' && pathKey(model.gesture.context.path) === pathKey(path) && model.gesture.context.index === index
    const [less, more] = branch.orientation === 'row' ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown']
    return h.div(
      [
        h.Role('separator'),
        h.Class(branch.orientation === 'row' ? styles.splitterRow : styles.splitterColumn),
        h.Tabindex(0),
        h.DataAttribute('wb-splitter', `${pathKey(path)}:${index}`),
        h.DataAttribute('active', String(active)),
        h.AriaOrientation(branch.orientation === 'row' ? 'vertical' : 'horizontal'),
        h.AriaValuenow(Math.round(before * 100)),
        h.AriaValuemin(5),
        h.AriaValuemax(95),
        h.AriaLabel('Resize'),
        h.OnPointerDown((_type, button, _sx, _sy, _t, clientX, clientY) =>
          button === 0 ? Option.some(Message.PressedSplitter({ path, index, x: clientX, y: clientY })) : Option.none(),
        ),
        h.OnKeyDownPreventDefault((key, modifiers) => {
          const step = modifiers.shiftKey ? 0.1 : 0.02
          if (key === less) return Option.some(Message.NudgedSplitter({ path, index, delta: -step }))
          if (key === more) return Option.some(Message.NudgedSplitter({ path, index, delta: step }))
          if (key === 'Enter') return Option.some(Message.EqualizedSplitter({ path }))
          return Option.none()
        }),
      ],
      [],
    )
  }

  const node = (model: Model, current: SplitNode, path: ReadonlyArray<number>, inputs: ViewInputs, h: HtmlBuilder<Message>): Html => {
    if (current._tag === 'Leaf') {
      const group = model.layout.groups[current.group]
      return group === undefined ? null : groupView(model, group, inputs, h, {})
    }
    return h.div(
      [h.Class(styles.branch), h.DataAttribute('wb-branch', pathKey(path)), h.DataAttribute('orientation', current.orientation)],
      current.children.flatMap((child, index) => [
        ...(index === 0 ? [] : [splitter(model, current, path, index - 1, h)]),
        h.div([h.Class(styles.child), h.Style({ flex: `${child.size} 1 0px` })], [node(model, child.node, [...path, index], inputs, h)]),
      ]),
    )
  }

  const ghost = (model: Model, h: HtmlBuilder<Message>): ReadonlyArray<Html> => {
    const context = model.gesture.context
    const panel = context.panel === null ? undefined : model.layout.panels[context.panel]
    if (model.gesture.value !== 'dragging' || panel === undefined) return []
    return [h.div([h.Class(styles.ghost), h.DataAttribute('wb-ghost', panel.id), h.Style({ left: `${context.x}px`, top: `${context.y}px` })], [titleOf(panel)])]
  }

  const notice = (model: Model, h: HtmlBuilder<Message>): ReadonlyArray<Html> =>
    model.notice === '' ? [] : [h.p([h.Class(styles.notice), h.Role('status'), h.DataAttribute('wb-notice', '')], [model.notice])]

  const phoneView = (model: Model, inputs: ViewInputs, h: HtmlBuilder<Message>): Html => {
    const panels = Layouts.panelOrder(model.layout)
    const current = Layouts.activePanel(model.layout) ?? panels[0]
    return h.section(
      [
        h.Class(styles.root),
        h.DataAttribute('wb-root', ''),
        h.DataAttribute('phone', ''),
        h.DataAttribute('wb-saved', String(model.saved >= model.revision)),
        h.AriaLabel('Workbench'),
      ],
      [
        h.div(
          [h.Class(styles.phone)],
          [
            // One panel needs no switcher: the row would only push the panel's own header down.
            panels.length < 2
              ? null
              : h.nav(
                  [h.Role('tablist'), h.Class(styles.switcher), h.AriaLabel('Open panels'), h.DataAttribute('wb-switcher', '')],
                  panels.map(panel =>
                    h.keyed('button')(
                      panel.id,
                      [
                        h.Type('button'),
                        h.Role('tab'),
                        h.Class(styles.switch),
                        h.DataAttribute('wb-switch', panel.id),
                        h.AriaSelected(current?.id === panel.id),
                        h.OnClick(Message.ActivatedTab({ panel: panel.id, focus: false })),
                      ],
                      [iconOf(panel, h), h.span([h.Class(styles.tabTitle)], [titleOf(panel)])],
                    ),
                  ),
                ),
            current === undefined
              ? h.p([h.Class(styles.empty)], ['No panels open.'])
              : h.div(
                  [h.Role('tabpanel'), h.Class(styles.phoneBody), h.DataAttribute('wb-body', current.id), h.AriaLabel(titleOf(current))],
                  [panelBody(model, current, inputs, h)],
                ),
          ],
        ),
        ...notice(model, h),
      ],
    )
  }

  const slotView = (model: Model, slot: NonNullable<ViewInputs['slot']>, h: HtmlBuilder<Message>): Html =>
    h.div(
      [h.Class(styles.slot), h.DataAttribute('wb-slot', slot.name)],
      orderContributions(registry.slotItems(slot.name)).ordered.map(item =>
        h.keyed('div')(
          item.id,
          [h.Class(styles.slot), h.DataAttribute('wb-slot-item', item.id)],
          [hostedBody({ model, key: slotItemKey(item), instance: `${slotItemKey(item)}#${slot.key ?? 'default'}`, input: slot.input, h })],
        ),
      ),
    )

  return defineView<Model, Message, ViewInputs>((model, inputs, h) => {
    if (inputs.slot !== undefined) return slotView(model, inputs.slot, h)
    if (model.phone) return phoneView(model, inputs, h)
    const layout = model.layout
    const maximized = layout.maximized === null ? undefined : layout.groups[layout.maximized]
    return h.section(
      [
        h.Class(styles.root),
        h.DataAttribute('wb-root', ''),
        h.DataAttribute('gesture', model.gesture.value),
        h.DataAttribute('wb-saved', String(model.saved >= model.revision)),
        h.AriaLabel('Workbench'),
        // A click's release can come before the gesture subscription listens: the root reports it itself.
        h.OnPointerUp(() => Option.some(Message.PointerReleased())),
      ],
      [
        layout.root === null
          ? h.p([h.Class(styles.empty)], ['No panels open.'])
          : maximized !== undefined
            ? groupView(model, maximized, inputs, h, { maximized: true })
            : node(model, layout.root, [], inputs, h),
        ...layout.floating.flatMap(entry => {
          const group = layout.groups[entry.group]
          return group === undefined ? [] : [groupView(model, group, inputs, h, { floating: entry.rect })]
        }),
        ...ghost(model, h),
        ...notice(model, h),
      ],
    )
  })
}
