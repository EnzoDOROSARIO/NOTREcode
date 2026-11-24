import { Effect, Option, Schema } from 'effect'
import { Command } from 'foldkit'
import { stepGesture } from './gesture.ts'
import { idleGesture } from './gesture-schema.ts'
import { documentVersion, LayoutDocument } from './layout/document.ts'
import { Layouts } from './layout/ops.ts'
import { type Layout, minimumFraction, type SplitNode } from './layout/schema.ts'
import { type KeyCommand, Message, type Model } from './model.ts'
import type { Registry } from './registry.ts'
import { LayoutStore } from './store.ts'

export const FocusSelector = Command.define('FocusSelector', {
  args: { selector: Schema.String },
  messages: [Message.FocusedElement],
  execute: ({ selector }) =>
    Effect.sync(() => {
      const element = document.querySelector(selector)
      if (element instanceof HTMLElement) element.focus()
      return Message.FocusedElement()
    }),
})

/** The persisted document: the layout and the states of its panels (encoded), including ones whose body never loaded. */
export const documentOf = <R>(model: Model, registry: Registry<R>): LayoutDocument => {
  const states: Record<string, LayoutDocument['states'][string]> = {}
  for (const panel of Object.values(model.layout.panels)) {
    const body = registry.loaded(panel.kind)
    const live = model.states[panel.id]
    const encoded = body === undefined || live === undefined ? Option.none() : body.encodeState(live)
    const stored = model.stored[panel.id]
    if (Option.isSome(encoded)) states[panel.id] = encoded.value
    else if (stored !== undefined) states[panel.id] = stored
  }
  return { version: documentVersion, layout: model.layout, states }
}

const tabSelector = (panel: string) => `[data-wb-tab="${panel}"]`

export const makeUpdate = <R>(options: { readonly registry: Registry<R>; readonly defaultDocument: () => LayoutDocument }) => {
  const registry = options.registry

  const SaveLayout = Command.define('SaveLayout', {
    args: { revision: Schema.Int, document: LayoutDocument },
    messages: [Message.Saved, Message.SaveFailed],
    execute: ({ revision, document }) =>
      Effect.gen(function* () {
        const store = yield* LayoutStore
        return yield* store.save(document).pipe(
          Effect.as(Message.Saved({ revision })),
          Effect.catch(message => Effect.succeed(Message.SaveFailed({ message }))),
        )
      }),
  })

  const LoadPresets = Command.define('LoadPresets', {
    messages: [Message.LoadedPresets, Message.PresetDone],
    execute: Effect.gen(function* () {
      const store = yield* LayoutStore
      if (store.presets === undefined) return Message.LoadedPresets({ presets: [] })
      return yield* store.presets.list.pipe(
        Effect.map(presets => Message.LoadedPresets({ presets: presets.map(preset => ({ name: preset.name, panels: preset.panels })) })),
        Effect.catch(notice => Effect.succeed(Message.PresetDone({ notice }))),
      )
    }),
  })

  const SavePreset = Command.define('SavePreset', {
    args: { name: Schema.String, document: LayoutDocument },
    messages: [Message.PresetDone],
    execute: ({ name, document }) =>
      Effect.gen(function* () {
        const store = yield* LayoutStore
        if (store.presets === undefined) return Message.PresetDone({ notice: 'This page keeps no named layouts.' })
        return yield* store.presets.save(name, document).pipe(
          Effect.as(Message.PresetDone({ notice: '' })),
          Effect.catch(notice => Effect.succeed(Message.PresetDone({ notice }))),
        )
      }),
  })

  const ApplyPreset = Command.define('ApplyPreset', {
    args: { name: Schema.String },
    messages: [Message.AppliedDocument, Message.PresetDone],
    execute: ({ name }) =>
      Effect.gen(function* () {
        const store = yield* LayoutStore
        if (store.presets === undefined) return Message.PresetDone({ notice: 'This page keeps no named layouts.' })
        return yield* store.presets.get(name).pipe(
          Effect.map(document => Message.AppliedDocument({ document })),
          Effect.catch(notice => Effect.succeed(Message.PresetDone({ notice }))),
        )
      }),
  })

  const LoadBody = Command.define('LoadBody', {
    args: { key: Schema.String },
    messages: [Message.LoadedBody, Message.FailedBody],
    execute: ({ key }) =>
      Effect.tryPromise(() => registry.load(key)).pipe(
        Effect.map(body => (body === undefined ? Message.FailedBody({ key, message: `nothing is registered under ${key}` }) : Message.LoadedBody({ key }))),
        Effect.catch(error => Effect.succeed(Message.FailedBody({ key, message: String(error.cause) }))),
      ),
  })

  type Return = { readonly model: Model; readonly commands?: ReadonlyArray<Command.Command<Message, never, R | LayoutStore>> }

  /** A layout change worth saving: bumps the revision the save subscription debounces on. */
  const commit = (model: Model, layout: Layout, commands: ReadonlyArray<Command.Command<Message, never, R | LayoutStore>> = []): Return =>
    layout === model.layout
      ? { model, commands }
      : { model: { ...model, layout, revision: model.revision + 1, states: keepStates(model.states, layout) }, commands }

  /** Panel states follow their panels; slot states (`slot:` keys) are not the layout's to drop. */
  const keepStates = (states: Model['states'], layout: Layout): Model['states'] =>
    Object.fromEntries(Object.entries(states).filter(([key]) => key.startsWith('slot:') || layout.panels[key] !== undefined))

  const focusActiveTab = (layout: Layout) => {
    const panel = Layouts.activePanel(layout)
    return panel === undefined ? [] : [FocusSelector({ selector: tabSelector(panel.id) })]
  }

  const keyCommand = (layout: Layout, command: KeyCommand): Layout => {
    switch (command) {
      case 'focusNext':
        return Layouts.focusAdjacent(layout, { step: 1 })
      case 'focusPrevious':
        return Layouts.focusAdjacent(layout, { step: -1 })
      case 'nextTab':
        return Layouts.cycleTab(layout, { step: 1 })
      case 'previousTab':
        return Layouts.cycleTab(layout, { step: -1 })
      case 'splitRight':
      case 'moveRight':
        return Layouts.splitActive(layout, { edge: 'right' })
      case 'splitDown':
      case 'moveDown':
        return Layouts.splitActive(layout, { edge: 'bottom' })
      case 'moveLeft':
        return Layouts.splitActive(layout, { edge: 'left' })
      case 'moveUp':
        return Layouts.splitActive(layout, { edge: 'top' })
      case 'closeTab': {
        const panel = Layouts.activePanel(layout)
        return panel === undefined ? layout : Layouts.closePanel(layout, { panel: panel.id })
      }
      case 'maximize':
        return layout.active === null ? layout : Layouts.toggleMaximize(layout, { group: layout.active })
      case 'float':
        if (layout.active === null) return layout
        return Layouts.isFloating(layout, layout.active)
          ? Layouts.dockGroup(layout, { group: layout.active })
          : Layouts.floatGroup(layout, { group: layout.active })
    }
  }

  /** Opening a kind that is single-instance, or an instance whose key is already open, focuses the open panel. */
  const open = (opened: Model, message: Extract<Message, { readonly _tag: 'OpenedPanel' }>): Return => {
    // Chosen from a group's menu: the menu closes like after any of its actions.
    const model = opened.menu === null ? opened : { ...opened, menu: null }
    const kind = registry.kind(message.kind)
    const key = kind?.instanceKey?.(message.params)
    const existing = Object.values(model.layout.panels).find(
      panel => panel.kind === message.kind && (kind?.multiple === false || (key !== undefined && kind?.instanceKey?.(panel.params) === key)),
    )
    if (existing !== undefined)
      return commit(model, Layouts.activatePanel(model.layout, { panel: existing.id }), [FocusSelector({ selector: tabSelector(existing.id) })])
    const group = model.layout.active === null ? undefined : model.layout.groups[model.layout.active]
    const focused = group === undefined ? undefined : model.layout.panels[group.active]
    const target = message.panel === undefined ? (message.replace === true ? focused : undefined) : model.layout.panels[message.panel]
    if (target?.kind === message.kind)
      return commit(
        model,
        Layouts.retargetPanel(model.layout, { panel: target.id, params: message.params, ...(message.title === undefined ? {} : { title: message.title }) }),
        [],
      )
    const id = Layouts.nextPanelId(model.layout)
    const layout = Layouts.openPanel(model.layout, {
      kind: message.kind,
      params: message.params,
      ...(message.title === undefined ? {} : { title: message.title }),
      ...(message.to === undefined ? {} : { to: message.to }),
    })
    return commit(model, layout, [FocusSelector({ selector: tabSelector(id) })])
  }

  const pointerMoved = (model: Model, message: Extract<Message, { readonly _tag: 'PointerMoved' }>): Return => {
    const gesture = stepGesture(model.gesture, { type: 'move', x: message.x, y: message.y, target: message.target })
    const context = gesture.context
    if (gesture.value === 'resizing' && message.extent > 0) {
      const start = { before: context.startSizes[context.index] ?? 0, after: context.startSizes[context.index + 1] ?? 0 }
      const along = branchAt(model.layout.root, context.path)?.orientation === 'column' ? message.y - context.startY : message.x - context.startX
      const pair = start.before + start.after
      const before = Math.min(Math.max(start.before + along / message.extent, minimumFraction), pair - minimumFraction)
      const sizes = context.startSizes.map((size, index) => (index === context.index ? before : index === context.index + 1 ? pair - before : size))
      return { model: { ...model, gesture, layout: Layouts.setSizes(model.layout, { path: context.path, sizes }) } }
    }
    if (gesture.value === 'movingFloat' && context.startRect !== null && context.group !== null && message.width > 0 && message.height > 0) {
      const rect = Layouts.clampRect({
        ...context.startRect,
        x: context.startRect.x + (message.x - context.startX) / message.width,
        y: context.startRect.y + (message.y - context.startY) / message.height,
      })
      return { model: { ...model, gesture, layout: Layouts.moveFloating(model.layout, { group: context.group, rect }) } }
    }
    return { model: gesture === model.gesture ? model : { ...model, gesture } }
  }

  const released = (model: Model): Return => {
    const gesture = model.gesture
    const next = { ...model, gesture: stepGesture(gesture, { type: 'release' }) }
    if (gesture.value === 'dragging' && gesture.context.panel !== null && gesture.context.target !== null)
      return commit(next, Layouts.movePanel(model.layout, { panel: gesture.context.panel, to: gesture.context.target }))
    if (gesture.value === 'resizing' || gesture.value === 'movingFloat') return { model: { ...next, revision: model.revision + 1 } }
    return { model: next }
  }

  const cancelled = (model: Model): Return => {
    const context = model.gesture.context
    const gesture = stepGesture(model.gesture, { type: 'cancel' })
    if (model.gesture.value === 'resizing')
      return { model: { ...model, gesture, layout: Layouts.setSizes(model.layout, { path: context.path, sizes: context.startSizes }) } }
    if (model.gesture.value === 'movingFloat' && context.group !== null && context.startRect !== null)
      return { model: { ...model, gesture, layout: Layouts.moveFloating(model.layout, { group: context.group, rect: context.startRect }) } }
    return { model: { ...model, gesture } }
  }

  const bodyMessage = (model: Model, message: Extract<Message, { readonly _tag: 'GotBodyMessage' }>): Return => {
    const body = registry.loaded(message.body)
    if (body === undefined) return { model }
    const stored = model.stored[message.instance]
    const current =
      model.states[message.instance] ??
      Option.getOrUndefined(stored === undefined ? Option.none() : body.decodeState(stored)) ??
      Option.getOrUndefined(body.init(message.input))?.state
    if (current === undefined) return { model }
    const next = body.update(current, message.message, message.input)
    if (Option.isNone(next)) return { model }
    const commands = Command.mapMessages(next.value.commands, inner =>
      Message.GotBodyMessage({ instance: message.instance, body: message.body, input: message.input, message: inner }),
    )
    const changed = next.value.state !== current || model.states[message.instance] === undefined
    return {
      model: changed ? { ...model, states: { ...model.states, [message.instance]: next.value.state }, revision: model.revision + 1 } : model,
      commands,
    }
  }

  return (model: Model, message: Message): Return =>
    Message.match<Return>(message, {
      Restored: ({ document, notice }) => {
        // A change made before the saved layout arrived wins: it is newer than what was stored.
        if (model.revision > 0) return { model: { ...model, restored: true, notice } }
        const restored = document ?? options.defaultDocument()
        return { model: { ...model, layout: restored.layout, stored: restored.states, states: {}, restored: true, notice } }
      },
      SaveDue: ({ revision }) =>
        revision === model.revision && model.restored ? { model, commands: [SaveLayout({ revision, document: documentOf(model, registry) })] } : { model },
      Saved: ({ revision }) => ({
        model: { ...model, saved: Math.max(model.saved, revision), notice: model.notice.startsWith('The layout was not saved') ? '' : model.notice },
      }),
      SaveFailed: ({ message: notice }) => ({ model: { ...model, notice } }),
      OpenedPanel: opened => open(model, opened),
      PressedTab: ({ panel, x, y, button }) => {
        if (button !== 0) return { model }
        const activated = commit(model, Layouts.activatePanel(model.layout, { panel }))
        return { model: { ...activated.model, gesture: stepGesture(model.gesture, { type: 'pressTab', panel, x, y }), menu: null } }
      },
      ActivatedTab: ({ panel, focus }) =>
        commit({ ...model, menu: null }, Layouts.activatePanel(model.layout, { panel }), focus ? [FocusSelector({ selector: tabSelector(panel) })] : []),
      ClosedTab: ({ panel }) => {
        const layout = Layouts.closePanel(model.layout, { panel })
        return commit({ ...model, menu: null }, layout, focusActiveTab(layout))
      },
      FocusedGroup: ({ group }) => (model.layout.active === group ? { model } : commit(model, Layouts.focusGroup(model.layout, { group }))),
      PressedSplitter: ({ path, index, x, y }) => {
        const sizes = branchSizes(model.layout, path)
        return { model: { ...model, gesture: stepGesture(model.gesture, { type: 'pressSplitter', path, index, x, y, sizes }) } }
      },
      NudgedSplitter: ({ path, index, delta }) => commit(model, Layouts.resize(model.layout, { path, index, delta })),
      EqualizedSplitter: ({ path }) => commit(model, Layouts.setSizes(model.layout, { path, sizes: branchSizes(model.layout, path).map(() => 1) })),
      PressedFloating: ({ group, x, y }) => {
        const entry = model.layout.floating.find(floating => floating.group === group)
        if (entry === undefined) return { model }
        const focused = Layouts.focusGroup(model.layout, { group })
        return { model: { ...model, layout: focused, gesture: stepGesture(model.gesture, { type: 'pressFloat', group, rect: entry.rect, x, y }) } }
      },
      PointerMoved: moved => pointerMoved(model, moved),
      PointerReleased: () => released(model),
      GestureCancelled: () => cancelled(model),
      Pressed: ({ command }) => {
        const layout = keyCommand(model.layout, command)
        return commit({ ...model, menu: null }, layout, layout === model.layout ? [] : focusActiveTab(layout))
      },
      ChoseGroupAction: ({ group, action }) => {
        const focused = Layouts.focusGroup(model.layout, { group })
        const layout =
          action === 'close'
            ? Layouts.closeGroup(model.layout, { group })
            : action === 'dock'
              ? Layouts.dockGroup(model.layout, { group })
              : keyCommand(focused, action === 'splitRight' ? 'splitRight' : action === 'splitDown' ? 'splitDown' : action === 'float' ? 'float' : 'maximize')
        return commit({ ...model, menu: null }, layout, focusActiveTab(layout))
      },
      ToggledMenu: ({ menu }) => {
        const next = model.menu === menu ? null : menu
        return { model: { ...model, menu: next, presetName: '' }, commands: next?.startsWith('menu:') === true ? [LoadPresets()] : [] }
      },
      LoadedPresets: ({ presets }) => ({ model: { ...model, presets } }),
      TypedPresetName: ({ value }) => ({ model: { ...model, presetName: value } }),
      SavedPreset: () => {
        const name = model.presetName.trim()
        if (name === '') return { model }
        return { model: { ...model, menu: null, presetName: '' }, commands: [SavePreset({ name, document: documentOf(model, registry) })] }
      },
      ChosePreset: ({ name }) => ({ model: { ...model, menu: null }, commands: [ApplyPreset({ name })] }),
      PresetDone: ({ notice }) => ({ model: { ...model, notice } }),
      MovedFloating: ({ group, rect }) => commit(model, Layouts.moveFloating(model.layout, { group, rect })),
      ChangedViewport: ({ phone }) => ({ model: model.phone === phone ? model : { ...model, phone, menu: null, gesture: idleGesture } }),
      ChangedKinds: ({ version }) => ({ model: { ...model, kinds: version } }),
      ShownBody: ({ key }) =>
        model.loaded.includes(key) || registry.loaded(key) !== undefined
          ? { model: model.loaded.includes(key) ? model : { ...model, loaded: [...model.loaded, key] } }
          : { model, commands: [LoadBody({ key })] },
      LoadedBody: ({ key }) => {
        const { [key]: _cleared, ...failed } = model.failed
        return { model: { ...model, loaded: model.loaded.includes(key) ? model.loaded : [...model.loaded, key], failed } }
      },
      FailedBody: ({ key, message: reason }) => ({ model: { ...model, failed: { ...model.failed, [key]: reason } } }),
      GotBodyMessage: inner => bodyMessage(model, inner),
      ResetLayout: () => {
        const fresh = options.defaultDocument()
        return { model: { ...model, layout: fresh.layout, stored: fresh.states, states: {}, menu: null, revision: model.revision + 1 } }
      },
      StartedBody: ({ instance, body: key, input }) => {
        const body = registry.loaded(key)
        if (body === undefined || model.states[instance] !== undefined || model.stored[instance] !== undefined) return { model }
        const started = Option.getOrUndefined(body.init(input))
        if (started === undefined) return { model }
        const commands = Command.mapMessages(started.commands, inner => Message.GotBodyMessage({ instance, body: key, input, message: inner }))
        return { model: { ...model, states: { ...model.states, [instance]: started.state } }, commands }
      },
      AppliedDocument: ({ document }) => ({
        model: { ...model, layout: document.layout, stored: document.states, states: {}, menu: null, revision: model.revision + 1 },
      }),
      FocusedElement: () => ({ model }),
    })
}

const branchAt = (root: SplitNode | null, path: ReadonlyArray<number>) => {
  const node = path.reduce<SplitNode | null>((current, index) => (current?._tag === 'Branch' ? (current.children[index]?.node ?? null) : null), root)
  return node?._tag === 'Branch' ? node : undefined
}

const branchSizes = (layout: Layout, path: ReadonlyArray<number>): ReadonlyArray<number> => branchAt(layout.root, path)?.children.map(child => child.size) ?? []
