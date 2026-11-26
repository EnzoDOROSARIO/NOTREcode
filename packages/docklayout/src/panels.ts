import { Duration, Effect, Queue, Schema, Stream } from 'effect'
import { Command, Subscription } from 'foldkit'
import { defineView } from 'foldkit/submodel'
import { Bundle } from 'foldkit-bundle'
import { GestureState, idleGesture } from './gesture-schema.ts'
import { documentVersion, DropTarget, emptyLayout, type Layout, type Panel, LayoutDocumentShape } from './layout/schema.ts'

type LayoutDocument = typeof LayoutDocumentShape.Type
import { Message, Model, type ViewInputs } from './model.ts'
import type { Registry } from './registry.ts'
import { LayoutStore } from './store.ts'

/**
 * The layout's eager half: Model, Messages, the boot read of the saved layout, the subscriptions and a `while`
 * view that draws the focused panel alone. Everything else (layout operations, the XState gesture machine, drop
 * targets, tabs, splitters, menus) is in `body.ts`, imported on the bundle's first Message.
 */

/** The preset's `phone` condition: below it the layout shows one panel at a time with a switcher. */
export const phoneQuery = '(max-width: 767px)'

const LoadLayout = Command.define('LoadLayout', {
  messages: [Message.Restored],
  execute: Effect.gen(function* () {
    const store = yield* LayoutStore
    return yield* store.load.pipe(
      Effect.map(document => Message.Restored({ document, notice: '' })),
      Effect.catch(notice => Effect.succeed(Message.Restored({ document: null, notice }))),
    )
  }),
})

const OpenArgs = {
  kind: Schema.String,
  params: Schema.Record(Schema.String, Schema.Json),
  title: Schema.optionalKey(Schema.String),
  to: Schema.optionalKey(DropTarget),
  replace: Schema.optionalKey(Schema.Boolean),
}

const OpenPanelIn = Command.define('OpenPanelIn', {
  args: OpenArgs,
  messages: [Message.OpenedPanel],
  execute: args => Effect.succeed(Message.OpenedPanel(args)),
})

const ResetToDefault = Command.define('ResetToDefault', { messages: [Message.ResetLayout], execute: Effect.succeed(Message.ResetLayout()) })

const ApplyDocument = Command.define('ApplyDocument', {
  args: { document: LayoutDocumentShape },
  messages: [Message.AppliedDocument],
  execute: args => Effect.succeed(Message.AppliedDocument(args)),
})

/**
 * What the shell asks of the layout from its own update (a thread chosen in the sidebar opens its panel). Each
 * helper hands the layout its own Message through a Command, so the declaration stays free of layout code.
 */
const helpers = {
  open: (model: Model, input: Schema.Struct.Type<typeof OpenArgs>) => ({ model, commands: [OpenPanelIn(input)] }),
  reset: (model: Model) => ({ model, commands: [ResetToDefault()] }),
  apply: (model: Model, document: LayoutDocument) => ({ model, commands: [ApplyDocument({ document })] }),
}

/** The Model before the saved layout is read: the default arrangement, nothing loaded, not yet restored. */
export const initialModel = (options: { readonly document: LayoutDocument; readonly kinds: number }): Model => ({
  layout: options.document.layout,
  states: {},
  stored: options.document.states,
  loaded: [],
  failed: {},
  gesture: idleGesture,
  phone: false,
  menu: null,
  restored: false,
  revision: 0,
  saved: 0,
  notice: '',
  kinds: options.kinds,
  presets: [],
  presetName: '',
  mainGroup: null,
  recent: [],
  zen: null,
})

const callbackStream = <A>(register: (emit: (value: A) => void) => () => void): Stream.Stream<A> =>
  Stream.callback<A>(queue =>
    Effect.gen(function* () {
      yield* Effect.acquireRelease(
        Effect.sync(() => register(value => Queue.offerUnsafe(queue, value))),
        unregister => Effect.sync(unregister),
      )
      return yield* Effect.never
    }),
  )

const mediaChanges = (query: string) =>
  callbackStream<boolean>(emit => {
    const list = window.matchMedia(query)
    const listener = (event: MediaQueryListEvent) => emit(event.matches)
    emit(list.matches)
    list.addEventListener('change', listener)
    return () => list.removeEventListener('change', listener)
  })

const editable = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]') !== null)

/**
 * The layout's keyboard commands, from the document: never while typing in a field (the composer keeps Enter,
 * ⌘Enter and Escape), never on ⌘ (⌘K stays the shell's). Escape closes an open layout menu.
 */
const keyCommands = (dependencies: { readonly menuOpen: boolean; readonly zen: boolean }): Stream.Stream<Message> =>
  Stream.unwrap(Effect.promise(() => import('./keys.ts')).pipe(Effect.map(keys => keyStream(dependencies, keys.commandFor))))

const keyStream = (
  dependencies: { readonly menuOpen: boolean; readonly zen: boolean },
  commandFor: typeof import('./keys.ts').commandFor,
): Stream.Stream<Message> =>
  callbackStream<Message>(emit => {
    const listener = (event: KeyboardEvent) => {
      if (event.defaultPrevented || editable(event.target)) return
      if (event.key === 'Escape' && dependencies.zen && !dependencies.menuOpen) {
        event.preventDefault()
        emit(Message.Pressed({ command: 'zen' }))
        return
      }
      if (event.key === 'Escape' && dependencies.menuOpen) {
        event.preventDefault()
        emit(Message.ToggledMenu({ menu: null }))
        return
      }
      const command = commandFor(event.code, event)
      if (command === undefined) return
      event.preventDefault()
      emit(Message.Pressed({ command }))
    }
    document.addEventListener('keydown', listener)
    return () => document.removeEventListener('keydown', listener)
  })

/** Pointer events while a gesture runs; the drop-target reading loads with the first gesture. */
const pointerMessages = (dependencies: { readonly value: GestureState; readonly path: string }): Stream.Stream<Message> => {
  if (dependencies.value === 'idle') return Stream.empty
  const path = dependencies.path === '' ? [] : dependencies.path.split('.').map(Number)
  const tracking = dependencies.value === 'pressed' || dependencies.value === 'dragging'
  return Stream.unwrap(
    Effect.promise(() => import('./dom.ts')).pipe(
      Effect.map(dom => {
        const moves = Stream.fromEventListener<PointerEvent>(document, 'pointermove').pipe(
          Stream.map(event => {
            const size = dom.LayoutDom.rootSize()
            return Message.PointerMoved({
              x: event.clientX,
              y: event.clientY,
              target: tracking ? dom.LayoutDom.dropTargetAt(event.clientX, event.clientY) : null,
              extent: dependencies.value === 'resizing' ? dom.LayoutDom.branchExtent(path) : 0,
              width: size.width,
              height: size.height,
            })
          }),
        )
        const releases = Stream.merge(Stream.fromEventListener(document, 'pointerup'), Stream.fromEventListener(window, 'blur')).pipe(
          Stream.map(() => Message.PointerReleased()),
        )
        const cancels = Stream.merge(
          Stream.fromEventListener(document, 'pointercancel'),
          Stream.fromEventListener<KeyboardEvent>(document, 'keydown').pipe(Stream.filter(event => event.key === 'Escape')),
        ).pipe(Stream.map(() => Message.GestureCancelled()))
        const streams: ReadonlyArray<Stream.Stream<Message>> = [moves, releases, cancels]
        return Stream.mergeAll(streams, { concurrency: streams.length })
      }),
    ),
  )
}

const focusedPanel = (layout: Layout): Panel | undefined => {
  const group = layout.active === null ? undefined : layout.groups[layout.active]
  return group === undefined ? undefined : layout.panels[group.active]
}

export interface LayoutOptions<R> {
  readonly registry: Registry<R>
  /** What a device with no saved layout (and Reset) shows. Default: nothing open. */
  readonly defaultDocument?: () => LayoutDocument
  /** Milliseconds a change waits before it is saved; later changes restart the wait. Default 400. */
  readonly saveDelay?: number
  /**
   * Every restored or applied layout passes through it before it is shown: a shell docks the panels it always had in
   * a layout saved before docks existed (`docks` absent). Must return a valid layout (use `Layouts`).
   */
  readonly upgrade?: (layout: Layout) => Layout
}

/**
 * The layout as a lazy Foldkit Bundle: place it once in the shell (`Bundle.withChild('panels', Panels)`),
 * draw it with a `panelView` for the shell's own panel kinds, and place it again with `viewIn` and a `slot` input to
 * draw a slot's items. It reads the saved layout at boot (never blocking the first paint) and saves after each
 * change, both through the `LayoutStore` the runtime provides.
 */
export const makeLayout = <R = never>(options: LayoutOptions<R>) => {
  const registry = options.registry
  const defaultDocument = options.defaultDocument ?? (() => ({ version: documentVersion, layout: emptyLayout, states: {} }))
  const saveDelay = Duration.millis(options.saveDelay ?? 400)

  const subscriptions = () =>
    Subscription.make<Model, Message>()(entry => ({
      viewport: entry(
        {},
        {
          modelToDependencies: () => ({}),
          dependenciesToStream: () => mediaChanges(phoneQuery).pipe(Stream.map(phone => Message.ChangedViewport({ phone }))),
        },
      ),
      kinds: entry(
        {},
        {
          modelToDependencies: () => ({}),
          dependenciesToStream: () =>
            callbackStream<number>(emit => registry.subscribe(() => emit(registry.version()))).pipe(Stream.map(version => Message.ChangedKinds({ version }))),
        },
      ),
      keys: entry(
        { menuOpen: Schema.Boolean, zen: Schema.Boolean },
        {
          modelToDependencies: model => ({ menuOpen: model.menu !== null, zen: model.zen !== null }),
          dependenciesToStream: keyCommands,
        },
      ),
      gesture: entry(
        { value: GestureState, path: Schema.String },
        {
          modelToDependencies: model => ({ value: model.gesture.value, path: model.gesture.context.path.join('.') }),
          dependenciesToStream: pointerMessages,
        },
      ),
      save: entry(
        { revision: Schema.Int, due: Schema.Boolean },
        {
          modelToDependencies: model => ({ revision: model.revision, due: model.restored && model.revision > model.saved }),
          dependenciesToStream: ({ revision, due }) =>
            due ? Stream.fromEffect(Effect.as(Effect.sleep(saveDelay), Message.SaveDue({ revision }))) : Stream.empty,
        },
      ),
    }))

  const Panels = Bundle.lazy(
    {
      name: 'Panels',
      Model,
      Message,
      init: () => ({ model: initialModel({ document: defaultDocument(), kinds: registry.version() }), commands: [LoadLayout()] }),
      subscriptions,
      helpers,
      // Until the body loads: the focused panel alone, drawn by the shell, so the first paint shows content.
      while: defineView<Model, Message, ViewInputs>((model, inputs, h) => {
        const panel = focusedPanel(model.layout)
        if (inputs.slot !== undefined || panel === undefined || inputs.panelView === undefined || registry.kind(panel.kind)?.body !== undefined)
          return h.div([h.DataAttribute('wb-root', ''), h.DataAttribute('wb-loading', '')], [])
        return h.div([h.DataAttribute('wb-root', ''), h.DataAttribute('wb-loading', '')], [inputs.panelView(panel)])
      }),
    },
    () =>
      import('./body.ts').then(chunk => chunk.makeBody({ registry, defaultDocument, ...(options.upgrade === undefined ? {} : { upgrade: options.upgrade }) })),
  )

  return { Panels, registry }
}
