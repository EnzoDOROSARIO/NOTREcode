import { css } from '@maocode/design'
import { Option, Schema } from 'effect'
import type { Html, HtmlBuilder } from 'foldkit/html'
import { Mount } from 'foldkit'
import { Effect } from 'effect'
import { defineView } from 'foldkit/submodel'
import { Layouts } from './layout/ops.ts'
import { type Branch, dockWidthBounds, type DropTarget, type Group, type Panel, type SplitNode } from './layout/schema.ts'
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
    _hover: { backgroundColor: 'accent' },
    '&:focus-visible, &[data-active="true"]': { backgroundColor: 'accent' },
  }),
  splitterColumn: css.class({
    position: 'relative',
    flex: '0 0 1px',
    backgroundColor: 'border',
    zIndex: 2,
    cursor: 'row-resize',
    outlineOffset: '0px',
    '&::after': { content: '""', position: 'absolute', inset: '-4px 0', touch: { inset: '-12px 0' } },
    _hover: { backgroundColor: 'accent' },
    '&:focus-visible, &[data-active="true"]': { backgroundColor: 'accent' },
  }),
  group: css.class({
    position: 'relative',
    display: 'flex',
    flexDirection: 'column',
    flex: '1 1 0px',
    minWidth: 0,
    minHeight: 0,
    backgroundColor: 'bg',
    '&[data-wb-floating]': {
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
    minHeight: '36px',
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
    backgroundColor: 'bg-sidebar',
    '[data-wb-floating] > &': { cursor: 'move' },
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
    gap: 1,
    flex: '0 0 auto',
    maxWidth: '240px',
    minHeight: '36px',
    paddingLeft: 1.5,
    paddingRight: 0.75,
    borderRightWidth: '1px',
    borderRightStyle: 'solid',
    borderRightColor: 'border',
    color: 'fg-muted',
    fontSize: 'sm',
    cursor: 'pointer',
    userSelect: 'none',
    outlineOffset: '-2px',
    transitionProperty: 'background-color, color',
    transitionDuration: 'fast',
    transitionTimingFunction: 'hover',
    _hover: { backgroundColor: 'bg-hover', color: 'fg', '& [data-wb-close]': { opacity: 1 } },
    '&[aria-selected="true"]': { backgroundColor: 'bg', color: 'fg' },
    '&[aria-selected="true"] [data-wb-close]': { opacity: 1 },
    // The selected tab joins its panel: it covers the strip's bottom hairline.
    '&[aria-selected="true"]::after': { content: '""', position: 'absolute', insetInline: 0, bottom: '-1px', height: '1px', backgroundColor: 'bg' },
    '&[data-focused="true"]::before': { content: '""', position: 'absolute', insetInline: 0, top: 0, height: '2px', backgroundColor: 'accent' },
    '&[data-insert="before"]::after': { content: '""', position: 'absolute', left: '-1px', top: 0, bottom: 0, width: '2px', backgroundColor: 'accent' },
    '&[data-insert="after"]::after': { content: '""', position: 'absolute', right: '-1px', top: 0, bottom: 0, width: '2px', backgroundColor: 'accent' },
    touch: { minHeight: '44px' },
  }),
  tabTitle: css.class({ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  icon: css.class({ display: 'inline-flex', flex: '0 0 auto', color: 'fg-subtle', fontSize: 'xs' }),
  glyph: css.class({ flex: 'none', width: '16px', height: '16px' }),
  glyphSmall: css.class({ flex: 'none', width: '14px', height: '14px' }),
  // A tab's close button shows on the selected tab and on hover, like an editor's; touch always shows it.
  close: css.class({ opacity: 0, '&:focus-visible': { opacity: 1 }, touch: { opacity: 1 } }),
  iconButton: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    flex: '0 0 auto',
    minWidth: '24px',
    minHeight: '24px',
    padding: 0,
    borderWidth: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-subtle',
    font: 'inherit',
    fontSize: 'sm',
    lineHeight: 'none',
    cursor: 'pointer',
    transitionProperty: 'background-color, color, opacity',
    transitionDuration: 'fast',
    transitionTimingFunction: 'hover',
    _hover: { backgroundColor: 'bg-active', color: 'fg' },
    '&[aria-expanded="true"]': { backgroundColor: 'bg-active', color: 'fg' },
    '&:active': { transform: 'scale(0.96)' },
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
    '&[data-above]': { top: 'auto', bottom: '100%', right: 0 },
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
    _hover: { backgroundColor: 'bg-hover' },
    '&:focus-visible': { backgroundColor: 'bg-hover' },
    '&[aria-current="true"]': { color: 'accent-ink' },
    touch: { minHeight: '44px' },
  }),
  contents: css.class({ display: 'contents' }),
  grow: css.class({ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  count: css.class({ color: 'fg-subtle', fontSize: 'xs', fontVariantNumeric: 'tabular-nums' }),
  menuHeading: css.class({ margin: 0, paddingInline: 1, paddingTop: 1, paddingBottom: 0.5, color: 'fg-subtle', fontSize: 'xs', fontWeight: 'medium' }),
  presetForm: css.class({ display: 'flex', gap: 0.5, padding: 0.5 }),
  presetInput: css.class({
    flex: 1,
    minWidth: 0,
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
    _placeholder: { color: 'fg-subtle' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '1px' },
    touch: { minHeight: '44px', fontSize: 'base' },
  }),
  menuSeparated: css.class({ marginTop: 0.5, borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border', borderRadius: 0, paddingTop: 0.5 }),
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
    alignItems: 'center',
    flex: '0 0 auto',
    gap: 0.5,
    padding: 0.5,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
    backgroundColor: 'bg-sidebar',
  }),
  switchList: css.class({ display: 'flex', flex: '1 1 auto', gap: 0.5, minWidth: 0, overflowX: 'auto', scrollbarWidth: 'none' }),
  switchItem: css.class({
    display: 'flex',
    alignItems: 'center',
    flex: '0 0 auto',
    borderRadius: 'md',
    '&[data-selected="true"]': { backgroundColor: 'bg', boxShadow: 'raised' },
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
    '&[aria-selected="true"]': { color: 'fg' },
  }),
  switchLead: css.class({ display: 'flex', alignItems: 'center', flex: '0 0 auto' }),
  phoneBody: css.class({ display: 'flex', flexDirection: 'column', flex: '1 1 auto', minHeight: 0, overflow: 'auto' }),
  zen: css.class({ display: 'flex', flexDirection: 'column', flex: '1 1 auto', minHeight: 0, overflow: 'auto' }),
  // Its own bar, in flow: an overlay in a corner would cover the shell's own controls there (the palette button).
  zenBar: css.class({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'flex-end',
    flex: '0 0 auto',
    paddingInline: 0.5,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
    backgroundColor: 'bg-sidebar',
  }),
  zenExit: css.class({ minWidth: '44px', minHeight: '44px' }),
  zenRoot: css.class({ flexDirection: 'column' }),
  slot: css.class({ display: 'contents' }),
  // The `⋯` of a budgeted slot (thread header, status bar): the menu's positioning box, next to the items it hides,
  // reaching 44 px targets on a phone.
  slotOverflow: css.class({ position: 'relative', display: 'flex', alignItems: 'center', flex: '0 0 auto', phone: { minHeight: '44px', minWidth: '44px' } }),
  center: css.class({ position: 'relative', display: 'flex', flex: '1 1 0px', minWidth: 0, minHeight: 0 }),
  rail: css.class({
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'stretch',
    gap: 0.25,
    flex: '0 0 auto',
    width: '64px',
    paddingBlock: 1,
    paddingInline: 0.5,
    backgroundColor: 'bg-sidebar',
    overflowY: 'auto',
    scrollbarWidth: 'none',
    '&[data-side="left"]': { borderRightWidth: '1px', borderRightStyle: 'solid', borderRightColor: 'border' },
    '&[data-side="right"]': { borderLeftWidth: '1px', borderLeftStyle: 'solid', borderLeftColor: 'border' },
  }),
  railItems: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25 }),
  railItem: css.class({
    position: 'relative',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 0.25,
    minHeight: '48px',
    paddingBlock: 0.5,
    paddingInline: 0.25,
    borderRadius: 'md',
    color: 'fg-muted',
    fontSize: '3xs',
    lineHeight: 'snug',
    cursor: 'pointer',
    userSelect: 'none',
    outlineOffset: '-2px',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    '&[aria-selected="true"]': { backgroundColor: 'bg-active', color: 'fg' },
    '&[data-insert="before"]::after': { content: '""', position: 'absolute', insetInline: '4px', top: '-2px', height: '2px', backgroundColor: 'accent' },
    '&[data-insert="after"]::after': { content: '""', position: 'absolute', insetInline: '4px', bottom: '-2px', height: '2px', backgroundColor: 'accent' },
  }),
  railIcon: css.class({ display: 'inline-flex', color: 'inherit', '& svg': { width: '18px', height: '18px' } }),
  railLabel: css.class({ maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  railFoot: css.class({ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 0.5, marginTop: 'auto', paddingTop: 1 }),
  dockList: css.class({
    position: 'relative',
    display: 'flex',
    flexDirection: 'column',
    flex: '0 0 auto',
    minWidth: 0,
    minHeight: 0,
    backgroundColor: 'bg-sidebar',
  }),
  dockHeader: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 0.5,
    flex: '0 0 auto',
    minHeight: '44px',
    paddingLeft: 2,
    paddingRight: 0.5,
    color: 'fg',
    fontSize: 'md',
    fontWeight: 'medium',
  }),
  dockBody: css.class({ position: 'relative', display: 'flex', flexDirection: 'column', flex: '1 1 auto', minWidth: 0, minHeight: 0, overflow: 'auto' }),
  dockSplitter: css.class({
    position: 'relative',
    flex: '0 0 1px',
    backgroundColor: 'border',
    zIndex: 2,
    cursor: 'col-resize',
    outlineOffset: '0px',
    '&::after': { content: '""', position: 'absolute', inset: '0 -4px', touch: { inset: '0 -12px' } },
    _hover: { backgroundColor: 'accent' },
    '&:focus-visible, &[data-active="true"]': { backgroundColor: 'accent' },
  }),
  dockDrop: css.class({
    position: 'absolute',
    top: 0,
    bottom: 0,
    zIndex: 25,
    width: '16px',
    backgroundColor: 'accent-subtle',
    '&[data-side="left"]': { left: 0 },
    '&[data-side="right"]': { right: 0 },
    '&[data-target="true"]': { backgroundColor: 'accent', opacity: 0.5 },
  }),
}

const groupActions: ReadonlyArray<{ readonly action: GroupAction; readonly title: string; readonly floating?: boolean }> = [
  { action: 'splitRight', title: 'Split right' },
  { action: 'splitDown', title: 'Split down' },
  { action: 'float', title: 'Float', floating: false },
  { action: 'dock', title: 'Dock', floating: true },
  { action: 'maximize', title: 'Maximize', floating: false },
  { action: 'zen', title: 'Zen mode' },
  { action: 'close', title: 'Close group' },
  { action: 'toLeft', title: 'Move to left sidebar' },
  { action: 'toRight', title: 'Move to right sidebar' },
]

/** A dock's own menu: its tab goes back to the main area or to the other side. */
const dockActions: Readonly<Record<'left' | 'right', ReadonlyArray<{ readonly action: GroupAction; readonly title: string }>>> = {
  left: [
    { action: 'toMain', title: 'Move to main area' },
    { action: 'toRight', title: 'Move to right sidebar' },
  ],
  right: [
    { action: 'toMain', title: 'Move to main area' },
    { action: 'toLeft', title: 'Move to left sidebar' },
  ],
}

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

/** The strip's own controls, in the shell icon set's style: 24-unit outlines, 1.75 stroke, `currentColor`. */
const glyphs = {
  close: ['M7 7l10 10', 'M17 7L7 17'],
  tabs: ['M7 10l5 5 5-5'],
  split: ['M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z', 'M12 4v16'],
  more: ['M6 12h.01', 'M12 12h.01', 'M18 12h.01'],
  sidebar: ['M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z', 'M9 4v16'],
} as const

const glyph = (name: keyof typeof glyphs, h: HtmlBuilder<Message>): Html =>
  h.svg(
    [
      h.Class(name === 'close' ? styles.glyphSmall : styles.glyph),
      h.ViewBox('0 0 24 24'),
      h.Fill('none'),
      h.Stroke('currentColor'),
      h.StrokeWidth(name === 'more' ? '2.5' : '1.75'),
      h.StrokeLinecap('round'),
      h.StrokeLinejoin('round'),
      h.AriaHidden(true),
    ],
    glyphs[name].map(d => h.path([h.D(d)])),
  )

export const makeView = <R>(registry: Registry<R>) => {
  const StartBody = Mount.define('LayoutStartBody', {
    args: { instance: Schema.String, key: Schema.String, input: Schema.Unknown },
    messages: [Message.StartedBody],
    execute: ({ instance, key, input }) => Effect.succeed(Message.StartedBody({ instance, body: key, input })),
  })

  const ShowBody = Mount.define('LayoutShowBody', {
    args: { key: Message.ShownBody.fields.key },
    messages: [Message.ShownBody],
    execute: ({ key }) => Effect.succeed(Message.ShownBody({ key })),
  })

  const titleOf = (panel: Panel, inputs: ViewInputs) => inputs.panelTitle?.(panel) ?? panel.title ?? registry.kind(panel.kind)?.title ?? panel.kind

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
      Option.getOrUndefined(body.init(options.input))?.state
    if (state === undefined)
      return h.p([h.Class(styles.placeholder), h.Role('alert')], ['This view was opened with settings it does not accept. Close it and open it again.'])
    const drawn = body.view({
      state,
      input: options.input,
      slotId: `wb-${options.instance}`,
      h,
      wrap: message => {
        const request = Schema.is(Schema.Json)(message) ? body.panelRequest?.(message) : undefined
        return request === undefined
          ? Message.GotBodyMessage({ instance: options.instance, body: options.key, input: options.input, message })
          : Message.OpenedPanel(request)
      },
    })
    // A fresh instance (no State yet, none saved) starts once it is on the page: its init State is kept, its Commands run.
    // The wrapper is always drawn, so the body's own element is not recreated when its first State is kept.
    const fresh = options.model.states[options.instance] === undefined && stored === undefined
    return h.div(
      [h.Class(styles.contents), ...(fresh ? [h.OnMount(StartBody({ instance: options.instance, key: options.key, input: options.input }))] : [])],
      [drawn],
    )
  }

  const panelBody = (model: Model, panel: Panel, inputs: ViewInputs, h: HtmlBuilder<Message>): Html => {
    const kind = registry.kind(panel.kind)
    if (kind === undefined)
      return h.p(
        [h.Class(styles.placeholder), h.Role('alert')],
        [`No plugin provides "${panel.kind}" panels any more. Close this tab, or install the plugin again to get it back.`],
      )
    if (kind.body !== undefined) return hostedBody({ model, key: kind.id, instance: panel.id, input: panel.params, h })
    return inputs.panelView === undefined ? h.p([h.Class(styles.placeholder)], [titleOf(panel, inputs)]) : inputs.panelView(panel)
  }

  /**
   * A panel's body keyed by its id: switching tabs in one group must not hand one instance's DOM (and its input
   * handlers) to another, or typing in the second instance updates the first.
   */
  const keyedBody = (model: Model, panel: Panel, inputs: ViewInputs, h: HtmlBuilder<Message>): Html =>
    h.keyed('div')(panel.id, [h.Class(styles.slot)], [panelBody(model, panel, inputs, h)])

  const tab = (model: Model, group: Group, panel: Panel, inputs: ViewInputs, h: HtmlBuilder<Message>): Html => {
    const title = titleOf(panel, inputs)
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
        h.Title(title),
        h.OnPointerDown((pointerType, button, _screenX, _screenY, _time, clientX, clientY, _pointerId, target) =>
          target instanceof Element && target.closest('[data-wb-close]') !== null
            ? Option.none()
            : Option.some(Message.PressedTab({ panel: panel.id, x: clientX, y: clientY, button: pointerType === 'mouse' ? button : 0 })),
        ),
        h.OnKeyDownPreventDefault((key, modifiers) => {
          // A modified key is a layout command (Ctrl+Alt+Enter maximizes), answered by the document listener.
          if (modifiers.ctrlKey || modifiers.altKey || modifiers.metaKey) return Option.none()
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
        h.span([h.Class(styles.tabTitle)], [title]),
        h.button(
          [
            h.Type('button'),
            h.Class(`${styles.iconButton} ${styles.close}`),
            h.DataAttribute('wb-close', panel.id),
            h.Tabindex(-1),
            h.AriaLabel(`Close ${title}`),
            h.OnClick(Message.ClosedTab({ panel: panel.id })),
          ],
          [glyph('close', h)],
        ),
      ],
    )
  }

  const overlayFor = (model: Model, group: Group, h: HtmlBuilder<Message>): ReadonlyArray<Html> => {
    const target = model.gesture.value === 'dragging' ? model.gesture.context.target : null
    if (target === null || (target._tag !== 'Center' && target._tag !== 'Edge') || target.group !== group.id) return []
    const zone = { inset: target._tag === 'Center' ? '0' : overlayInsets[target.edge] }
    return [h.div([h.Class(styles.overlay), h.DataAttribute('wb-overlay', target._tag === 'Center' ? 'center' : target.edge), h.Style(zone)], [])]
  }

  /** Saved layouts (`docklayout.presets.*`): apply one, save the current arrangement under a name, or go back to the default. */
  const presetItems = (model: Model, h: HtmlBuilder<Message>): ReadonlyArray<Html> => [
    h.p([h.Class(`${styles.menuHeading} ${styles.menuSeparated}`), h.AriaHidden(true)], ['Layouts']),
    ...model.presets.map(preset =>
      h.button(
        [
          h.Type('button'),
          h.Role('menuitem'),
          h.Class(styles.menuItem),
          h.DataAttribute('wb-preset', preset.name),
          h.OnClick(Message.ChosePreset({ name: preset.name })),
        ],
        [h.span([h.Class(styles.grow)], [preset.name]), h.span([h.Class(styles.count)], [String(preset.panels)])],
      ),
    ),
    h.form(
      [h.Class(styles.presetForm), h.AriaLabel('Save this layout'), h.OnSubmit(Message.SavedPreset())],
      [
        h.input([
          h.Type('text'),
          h.Class(styles.presetInput),
          h.Placeholder('Save layout as…'),
          h.AriaLabel('Layout name'),
          h.DataAttribute('wb-preset-name', ''),
          h.Value(model.presetName),
          h.OnInput(value => Message.TypedPresetName({ value })),
        ]),
        h.button([h.Type('submit'), h.Class(styles.menuItem), h.Disabled(model.presetName.trim() === ''), h.DataAttribute('wb-preset-save', '')], ['Save']),
      ],
    ),
    h.button(
      [h.Type('button'), h.Role('menuitem'), h.Class(styles.menuItem), h.DataAttribute('wb-reset', ''), h.OnClick(Message.ResetLayout())],
      ['Reset layout'],
    ),
  ]

  const groupMenu = (model: Model, group: Group, floating: boolean, inputs: ViewInputs, h: HtmlBuilder<Message>): ReadonlyArray<Html> => {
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
            .concat(
              // Every registered kind, plugins' included: the "new tab" chooser lives in the group's menu.
              registry
                .kinds()
                .map(kind =>
                  h.button(
                    [
                      h.Type('button'),
                      h.Role('menuitem'),
                      h.Class(`${styles.menuItem} ${kind === registry.kinds()[0] ? styles.menuSeparated : ''}`),
                      h.DataAttribute('wb-open-kind', kind.id),
                      h.OnClick(Message.OpenedPanel({ kind: kind.id, params: {}, to: { _tag: 'Center', group: group.id } })),
                    ],
                    [kind.icon === undefined ? null : h.span([h.Class(styles.icon), h.AriaHidden(true)], [kind.icon(h)]), `New ${kind.title}`],
                  ),
                ),
            )
            .concat(presetItems(model, h))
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
                      [titleOf(panel, inputs)],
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
        [glyph('tabs', h)],
      ),
      h.button(
        [
          h.Type('button'),
          h.Class(styles.iconButton),
          h.AriaLabel('Split right'),
          h.DataAttribute('wb-split', group.id),
          h.OnClick(Message.ChoseGroupAction({ group: group.id, action: 'splitRight' })),
        ],
        [glyph('split', h)],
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
        [glyph('more', h)],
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
        h.AriaLabel(panel === undefined ? 'Empty group' : `${titleOf(panel, inputs)} group`),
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
                return entry === undefined ? [] : [tab(model, group, entry, inputs, h)]
              }),
            ),
            h.div([h.Class(styles.actions)], groupMenu(model, group, floating !== undefined, inputs, h)),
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
          [panel === undefined ? null : keyedBody(model, panel, inputs, h), ...overlayFor(model, group, h)],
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

  const ghost = (model: Model, inputs: ViewInputs, h: HtmlBuilder<Message>): ReadonlyArray<Html> => {
    const context = model.gesture.context
    const panel = context.panel === null ? undefined : model.layout.panels[context.panel]
    if (model.gesture.value !== 'dragging' || panel === undefined) return []
    return [
      h.div(
        [h.Class(styles.ghost), h.DataAttribute('wb-ghost', panel.id), h.Style({ left: `${context.x}px`, top: `${context.y}px` })],
        [titleOf(panel, inputs)],
      ),
    ]
  }

  const dragTarget = (model: Model) => (model.gesture.value === 'dragging' ? model.gesture.context.target : null)

  /** One rail item: the dock's tab, drawn as an icon over a short label; a press starts a drag, a click shows or collapses. */
  const railItem = (model: Model, side: 'left' | 'right', group: Group, panel: Panel, inputs: ViewInputs, h: HtmlBuilder<Message>): Html => {
    const title = titleOf(panel, inputs)
    const collapsed = Layouts.docksOf(model.layout)[side].collapsed
    const selected = group.active === panel.id && !collapsed
    const position = group.panels.indexOf(panel.id)
    const target = dragTarget(model)
    const insert =
      target?._tag === 'Dock' && target.side === side
        ? target.index === position
          ? 'before'
          : target.index === group.panels.length && position === group.panels.length - 1
            ? 'after'
            : undefined
        : undefined
    return h.keyed('div')(
      panel.id,
      [
        h.Role('tab'),
        h.Id(`wb-tab-${panel.id}`),
        h.DataAttribute('wb-tab', panel.id),
        h.DataAttribute('wb-rail-item', panel.id),
        h.Class(styles.railItem),
        h.AriaSelected(selected),
        h.AriaControls(`wb-panel-${group.id}`),
        ...(insert === undefined ? [] : [h.DataAttribute('insert', insert)]),
        h.Tabindex(group.active === panel.id ? 0 : -1),
        h.Title(title),
        h.OnPointerDown((pointerType, button, _sx, _sy, _t, clientX, clientY) =>
          Option.some(Message.PressedTab({ panel: panel.id, x: clientX, y: clientY, button: pointerType === 'mouse' ? button : 0 })),
        ),
        h.OnClick(Message.ClickedRail({ panel: panel.id })),
        h.OnKeyDownPreventDefault((key, modifiers) => {
          if (modifiers.ctrlKey || modifiers.altKey || modifiers.metaKey) return Option.none()
          const index = group.panels.indexOf(panel.id)
          const neighbour =
            key === 'ArrowDown' ? group.panels[index + 1] : key === 'ArrowUp' ? group.panels[index - 1] : tabNeighbours[key]?.(group.panels, index)
          if (neighbour !== undefined) return Option.some(Message.ActivatedTab({ panel: neighbour, focus: true }))
          if (key === 'Delete') return Option.some(Message.ClosedTab({ panel: panel.id }))
          if (key === 'Enter' || key === ' ') return Option.some(Message.ClickedRail({ panel: panel.id }))
          return Option.none()
        }),
      ],
      [
        h.span([h.Class(styles.railIcon), h.AriaHidden(true)], [registry.kind(panel.kind)?.icon?.(h) ?? glyph('sidebar', h)]),
        h.span([h.Class(styles.railLabel)], [title]),
      ],
    )
  }

  /** A side area: the rail (its group's tabs, vertical) and, unless collapsed, the shown panel with a resize handle. */
  const dockView = (model: Model, side: 'left' | 'right', inputs: ViewInputs, h: HtmlBuilder<Message>): ReadonlyArray<Html> => {
    const dock = Layouts.docksOf(model.layout)[side]
    const group = dock.group === null ? undefined : model.layout.groups[dock.group]
    const foot = inputs.railFoot?.(side) ?? null
    const target = dragTarget(model)
    // An empty dock with nothing at its foot draws no rail; while a tab is dragged it is a thin drop strip at the edge.
    if (group === undefined && foot === null)
      return model.gesture.value === 'dragging'
        ? [
            h.div(
              [
                h.Class(styles.dockDrop),
                h.DataAttribute('side', side),
                h.DataAttribute('wb-dock-side', side),
                h.DataAttribute('target', String(target?._tag === 'Dock' && target.side === side)),
                h.AriaHidden(true),
              ],
              [],
            ),
          ]
        : []
    const rail = h.div(
      [h.Class(styles.rail), h.DataAttribute('side', side), h.DataAttribute('wb-dock-side', side), h.DataAttribute('wb-rail', side)],
      [
        h.div(
          [
            h.Role('tablist'),
            h.Class(styles.railItems),
            h.AriaOrientation('vertical'),
            h.AriaLabel(side === 'left' ? 'Left sidebar' : 'Right sidebar'),
            ...(group === undefined ? [] : [h.DataAttribute('wb-rail-group', group.id)]),
          ],
          group === undefined
            ? []
            : group.panels.flatMap(id => {
                const panel = model.layout.panels[id]
                return panel === undefined ? [] : [railItem(model, side, group, panel, inputs, h)]
              }),
        ),
        foot === null ? null : h.div([h.Class(styles.railFoot)], [foot]),
      ],
    )
    const shown = group === undefined ? undefined : model.layout.panels[group.active]
    if (group === undefined || shown === undefined || dock.collapsed) return [h.keyed('div')(`dock-${side}`, [h.Class(styles.contents)], [rail])]
    const title = titleOf(shown, inputs)
    const menuKey = `menu:${group.id}`
    const list = h.section(
      [
        h.Class(styles.dockList),
        h.DataAttribute('wb-dock', side),
        h.DataAttribute('wb-group', group.id),
        h.DataAttribute('active-group', String(model.layout.active === group.id)),
        h.Style({ width: `${dock.width}px` }),
        h.AriaLabel(`${title} sidebar`),
        h.OnPointerDown(() => (model.layout.active === group.id ? Option.none() : Option.some(Message.FocusedGroup({ group: group.id })))),
      ],
      [
        h.div(
          [h.Class(styles.dockHeader)],
          [
            h.span([h.Class(styles.grow)], [title]),
            h.div(
              [h.Class(styles.actions)],
              [
                h.button(
                  [
                    h.Type('button'),
                    h.Class(styles.iconButton),
                    h.AriaLabel('Sidebar actions'),
                    h.AriaHasPopup('menu'),
                    h.AriaExpanded(model.menu === menuKey),
                    h.DataAttribute('wb-menu', group.id),
                    h.OnClick(Message.ToggledMenu({ menu: menuKey })),
                  ],
                  [glyph('more', h)],
                ),
                h.button(
                  [
                    h.Type('button'),
                    h.Class(styles.iconButton),
                    h.AriaLabel(side === 'left' ? 'Hide the left sidebar' : 'Hide the right sidebar'),
                    h.Title('Ctrl+Alt+B'),
                    h.DataAttribute('wb-dock-toggle', side),
                    h.OnClick(Message.ToggledDock({ side })),
                  ],
                  [glyph('sidebar', h)],
                ),
                ...(model.menu === menuKey
                  ? [
                      h.div(
                        [h.Role('menu'), h.Class(styles.menu), h.AriaLabel('Sidebar actions')],
                        [
                          ...dockActions[side].map(item =>
                            h.button(
                              [
                                h.Type('button'),
                                h.Role('menuitem'),
                                h.Class(styles.menuItem),
                                h.DataAttribute('wb-action', item.action),
                                h.OnClick(Message.ChoseGroupAction({ group: group.id, action: item.action })),
                              ],
                              [item.title],
                            ),
                          ),
                          h.button(
                            [
                              h.Type('button'),
                              h.Role('menuitem'),
                              h.Class(styles.menuItem),
                              h.DataAttribute('wb-action', 'closeTab'),
                              h.OnClick(Message.ClosedTab({ panel: shown.id })),
                            ],
                            [`Close ${title}`],
                          ),
                        ],
                      ),
                    ]
                  : []),
              ],
            ),
          ],
        ),
        h.div(
          [
            h.Role('tabpanel'),
            h.Id(`wb-panel-${group.id}`),
            h.Class(styles.dockBody),
            h.AriaLabelledBy(`wb-tab-${group.active}`),
            h.DataAttribute('wb-body', group.active),
          ],
          [keyedBody(model, shown, inputs, h), ...overlayFor(model, group, h)],
        ),
      ],
    )
    const resizing = model.gesture.value === 'resizing' && model.gesture.context.path[0] === (side === 'left' ? -1 : -2)
    const splitterView = h.div(
      [
        h.Role('separator'),
        h.Class(styles.dockSplitter),
        h.Tabindex(0),
        h.DataAttribute('wb-dock-splitter', side),
        h.DataAttribute('active', String(resizing)),
        h.AriaOrientation('vertical'),
        h.AriaValuenow(dock.width),
        h.AriaValuemin(dockWidthBounds.minimum),
        h.AriaValuemax(dockWidthBounds.maximum),
        h.AriaLabel(side === 'left' ? 'Resize the left sidebar' : 'Resize the right sidebar'),
        h.OnPointerDown((_type, button, _sx, _sy, _t, clientX, clientY) =>
          button === 0 ? Option.some(Message.PressedDockSplitter({ side, x: clientX, y: clientY })) : Option.none(),
        ),
        h.OnKeyDownPreventDefault((key, modifiers) => {
          const step = (modifiers.shiftKey ? 64 : 16) * (side === 'left' ? 1 : -1)
          if (key === 'ArrowRight') return Option.some(Message.NudgedDock({ side, delta: step }))
          if (key === 'ArrowLeft') return Option.some(Message.NudgedDock({ side, delta: -step }))
          return Option.none()
        }),
      ],
      [],
    )
    return [h.keyed('div')(`dock-${side}`, [h.Class(styles.contents)], side === 'left' ? [rail, list, splitterView] : [splitterView, list, rail])]
  }

  const notice = (model: Model, h: HtmlBuilder<Message>): ReadonlyArray<Html> =>
    model.notice === '' ? [] : [h.p([h.Class(styles.notice), h.Role('status'), h.DataAttribute('wb-notice', '')], [model.notice])]

  const phoneView = (model: Model, inputs: ViewInputs, h: HtmlBuilder<Message>): Html => {
    const panels = Layouts.panelOrder(model.layout)
    const current = Layouts.activePanel(model.layout) ?? panels[0]
    const lead = inputs.phoneLead?.(current) ?? null
    return h.section(
      [
        h.Class(styles.root),
        h.DataAttribute('wb-root', ''),
        h.DataAttribute('phone', ''),
        h.DataAttribute('wb-saved', String(model.saved >= model.revision)),
        h.AriaLabel('Panels'),
      ],
      [
        h.div(
          [h.Class(styles.phone)],
          [
            // One panel needs no switcher (the row would only push the panel's own header down), unless the shell has
            // a lead control for it: a panel without the shell's own chrome (Usage) still gets the way back.
            panels.length < 2 && lead === null
              ? null
              : h.div(
                  [h.Class(styles.switcher), h.DataAttribute('wb-switcher', '')],
                  [
                    lead === null ? null : h.div([h.Class(styles.switchLead), h.DataAttribute('wb-phone-lead', '')], [lead]),
                    h.nav(
                      [h.Role('tablist'), h.Class(styles.switchList), h.AriaLabel('Open panels')],
                      panels.map(panel => {
                        const title = titleOf(panel, inputs)
                        return h.keyed('div')(
                          panel.id,
                          [h.Class(styles.switchItem), h.DataAttribute('selected', String(current?.id === panel.id))],
                          [
                            h.button(
                              [
                                h.Type('button'),
                                h.Role('tab'),
                                h.Class(styles.switch),
                                h.DataAttribute('wb-switch', panel.id),
                                h.AriaSelected(current?.id === panel.id),
                                h.OnClick(Message.ActivatedTab({ panel: panel.id, focus: false })),
                              ],
                              [iconOf(panel, h), h.span([h.Class(styles.tabTitle)], [title])],
                            ),
                            h.button(
                              [
                                h.Type('button'),
                                h.Class(styles.iconButton),
                                h.DataAttribute('wb-switch-close', panel.id),
                                h.AriaLabel(`Close ${title}`),
                                h.OnClick(Message.ClosedTab({ panel: panel.id })),
                              ],
                              [glyph('close', h)],
                            ),
                          ],
                        )
                      }),
                    ),
                  ],
                ),
            current === undefined
              ? h.div([h.Class(styles.empty), h.DataAttribute('wb-empty', '')], [inputs.emptyMain?.() ?? 'No panels open.'])
              : h.div(
                  [h.Role('tabpanel'), h.Class(styles.phoneBody), h.DataAttribute('wb-body', current.id), h.AriaLabel(titleOf(current, inputs))],
                  [keyedBody(model, current, inputs, h)],
                ),
          ],
        ),
        ...notice(model, h),
      ],
    )
  }

  /** Zen mode: one panel alone, the layout untouched behind it, a bar with a 44 px way out above it. */
  const zenView = (model: Model, panel: Panel, inputs: ViewInputs, h: HtmlBuilder<Message>): Html =>
    h.section(
      [
        h.Class(`${styles.root} ${styles.zenRoot}`),
        h.DataAttribute('wb-root', ''),
        h.DataAttribute('wb-zen', ''),
        h.DataAttribute('wb-saved', String(model.saved >= model.revision)),
        h.AriaLabel('Panels'),
      ],
      [
        h.div(
          [h.Class(styles.zenBar), h.DataAttribute('wb-zen-bar', '')],
          [
            h.button(
              [
                h.Type('button'),
                h.Class(`${styles.iconButton} ${styles.zenExit}`),
                h.DataAttribute('wb-zen-exit', ''),
                h.AriaLabel('Leave zen mode'),
                h.Title('Leave zen mode (Ctrl+Alt+Z, Escape)'),
                h.OnClick(Message.Pressed({ command: 'zen' })),
              ],
              [glyph('close', h)],
            ),
          ],
        ),
        h.div(
          [h.Class(styles.zen), h.Role('tabpanel'), h.DataAttribute('wb-body', panel.id), h.AriaLabel(titleOf(panel, inputs))],
          [keyedBody(model, panel, inputs, h)],
        ),
        ...notice(model, h),
      ],
    )

  const slotView = (model: Model, slot: NonNullable<ViewInputs['slot']>, h: HtmlBuilder<Message>): Html => {
    const ordered = orderContributions(registry.slotItems(slot.name)).ordered
    const items = slot.item === undefined ? ordered : ordered.filter(item => item.id === slot.item)
    const status = slot.name === 'statusbar.items'
    // The thread header and the status bar keep three items visible and fold the rest by rank (`⋯`); contextual slots
    // have no budget.
    const budget = status || slot.name === 'thread.header.actions'
    const shown = budget ? items.slice(0, 3) : items
    const draw = (item: (typeof items)[number]) => {
      const key = slotItemKey(item)
      return h.keyed('div')(
        item.id,
        [h.Class(styles.slot), h.DataAttribute('wb-slot-item', item.id)],
        [hostedBody({ model, key, instance: `${key}#${slot.key ?? 'default'}`, input: slot.input, h })],
      )
    }
    if (shown.length === items.length) return h.div([h.Class(styles.slot), h.DataAttribute('wb-slot', slot.name)], shown.map(draw))
    // The menu's open state is a `menu:` key in the Model, so closing (`Escape`) can focus the button again.
    const menu = `slot:${slot.name}:${slot.key ?? ''}`
    const open = model.menu === menu
    const close = Message.ToggledMenu({ menu: null })
    return h.div(
      [h.Class(styles.slot), h.DataAttribute('wb-slot', slot.name)],
      [
        ...shown.map(draw),
        h.div(
          [
            h.Class(styles.slotOverflow),
            h.OnKeyDownFocus(name => (open && name === 'Escape' ? Option.some({ focusSelector: `[id="${menu}"]`, message: close }) : Option.none())),
          ],
          [
            h.button(
              [
                h.Id(menu),
                h.Type('button'),
                h.Class(styles.iconButton),
                h.DataAttribute('wb-slot-overflow', ''),
                h.AriaLabel(status ? 'More status items' : 'More thread actions'),
                h.AriaExpanded(open),
                h.OnClick(Message.ToggledMenu({ menu })),
              ],
              [glyph('more', h)],
            ),
            open ? h.div(status ? [h.Class(styles.menu), h.DataAttribute('above', '')] : [h.Class(styles.menu)], items.slice(3).map(draw)) : null,
          ],
        ),
      ],
    )
  }

  return defineView<Model, Message, ViewInputs>((model, inputs, h) => {
    if (inputs.slot !== undefined) return slotView(model, inputs.slot, h)
    const zen = model.zen === null ? undefined : model.layout.panels[model.zen]
    if (zen !== undefined) return zenView(model, zen, inputs, h)
    if (model.phone) return phoneView(model, inputs, h)
    const layout = model.layout
    const maximized = layout.maximized === null ? undefined : layout.groups[layout.maximized]
    return h.section(
      [
        h.Class(styles.root),
        h.DataAttribute('wb-root', ''),
        h.DataAttribute('gesture', model.gesture.value),
        h.DataAttribute('wb-saved', String(model.saved >= model.revision)),
        h.AriaLabel('Panels'),
        // A click's release can come before the gesture subscription listens: the root reports it itself.
        h.OnPointerUp(() => Option.some(Message.PointerReleased())),
      ],
      [
        ...dockView(model, 'left', inputs, h),
        h.keyed('div')(
          'center',
          [h.Class(styles.center), h.DataAttribute('wb-center', '')],
          [
            layout.root === null
              ? h.div([h.Class(styles.empty), h.DataAttribute('wb-empty', '')], [inputs.emptyMain?.() ?? 'No panels open.'])
              : maximized !== undefined
                ? groupView(model, maximized, inputs, h, { maximized: true })
                : node(model, layout.root, [], inputs, h),
            ...layout.floating.flatMap(entry => {
              const group = layout.groups[entry.group]
              return group === undefined ? [] : [groupView(model, group, inputs, h, { floating: entry.rect })]
            }),
          ],
        ),
        ...dockView(model, 'right', inputs, h),
        ...ghost(model, inputs, h),
        ...notice(model, h),
      ],
    )
  })
}
