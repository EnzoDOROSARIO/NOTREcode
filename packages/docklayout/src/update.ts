import { Effect, Option, Schema } from 'effect'
import { Command } from 'foldkit'
import { stepGesture } from './gesture.ts'
import { idleGesture } from './gesture-schema.ts'
import { documentVersion, LayoutDocument } from './layout/document.ts'
import { Layouts } from './layout/ops.ts'
import { type DockSide, type Layout, minimumFraction, type Panel, type SplitNode } from './layout/schema.ts'
import { type KeyCommand, Message, type Model } from './model.ts'
import type { Registry } from './registry.ts'
import { LayoutStore } from './store.ts'

const FocusSelector = Command.define('FocusSelector', {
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

/** A dock's width resize rides the splitter gesture under a negative path, so the FSM needs no second resize state. */
const dockPath = { left: [-1], right: [-2] } as const
const dockOfPath = (path: ReadonlyArray<number>): DockSide | undefined => (path[0] === -1 ? 'left' : path[0] === -2 ? 'right' : undefined)

export const makeUpdate = <R>(options: {
  readonly registry: Registry<R>
  readonly defaultDocument: () => LayoutDocument
  readonly upgrade?: (layout: Layout) => Layout
}) => {
  const registry = options.registry
  const upgrade = options.upgrade ?? ((layout: Layout) => layout)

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
      : {
          model: {
            ...model,
            layout,
            revision: model.revision + 1,
            states: keepStates(model.states, layout),
            mainGroup: layout.active !== null && Layouts.mainGroups(layout).includes(layout.active) ? layout.active : model.mainGroup,
            recent: remember(model.recent, Layouts.activePanel(model.layout)?.id, Layouts.activePanel(layout)?.id, layout),
            zen: stillZen(model, layout),
          },
          commands,
        }

  /** Where a panel opened without a target goes: the focused group, or the main area when a dock or nothing has focus. */
  const openTarget = (model: Model): string | undefined => {
    const active = model.layout.active
    const main = Layouts.mainGroups(model.layout)
    if (active !== null && Layouts.dockOf(model.layout, active) === undefined) return active
    return model.mainGroup !== null && main.includes(model.mainGroup) ? model.mainGroup : main[0]
  }

  /** Zen shows one panel alone: the given group's, else the main area's focused one. Leaving focuses its tab again. */
  const toggleZen = (model: Model, group?: string): Return => {
    if (model.zen !== null) {
      const left = model.zen
      return { model: { ...model, zen: null }, commands: [FocusSelector({ selector: tabSelector(left) })] }
    }
    const into = group ?? openTarget(model)
    const panel = into === undefined ? undefined : model.layout.groups[into]?.active
    return panel === undefined ? { model } : { model: { ...model, zen: panel, menu: null } }
  }

  /** Panel states follow their panels; slot states (`slot:` keys) are not the layout's to drop. */
  const keepStates = (states: Model['states'], layout: Layout): Model['states'] =>
    Object.fromEntries(Object.entries(states).filter(([key]) => key.startsWith('slot:') || layout.panels[key] !== undefined))

  /** Which open panel this one duplicates: its kind when single-instance, else its kind and instance key. */
  const identity = (panel: Panel): string | undefined => {
    const kind = registry.kind(panel.kind)
    if (kind?.multiple === false) return panel.kind
    const key = kind?.instanceKey?.(panel.params)
    return key === undefined ? undefined : `${panel.kind}/${key}`
  }

  /**
   * A layout from storage, a preset or an older build can hold a second instance of a single-instance kind or key: the
   * shell draws such kinds through one placement, and two draws of it crash the page. Later copies close.
   */
  const singleInstances = (layout: Layout): Layout => {
    const seen = new Set<string>()
    return Layouts.panelOrder(layout).reduce((next, panel) => {
      const id = identity(panel)
      if (id === undefined) return next
      if (seen.has(id)) return Layouts.closePanel(next, { panel: panel.id })
      seen.add(id)
      return next
    }, layout)
  }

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
      case 'toggleLeft':
        return Layouts.toggleDock(layout, { side: 'left' })
      case 'toggleRight':
        return Layouts.toggleDock(layout, { side: 'right' })
      case 'zen':
        return layout
    }
  }

  /** Moves a group's shown tab into a dock or out of one into the split tree (the menu's keyboard way to do a drag). */
  const moveShown = (layout: Layout, group: string, action: 'toLeft' | 'toRight' | 'toMain'): Layout => {
    const panel = layout.groups[group]?.active
    if (panel === undefined) return layout
    if (action === 'toMain') return Layouts.movePanel(layout, { panel, to: { _tag: 'Root', edge: 'right' } })
    const side = action === 'toLeft' ? 'left' : 'right'
    const dockGroup = Layouts.docksOf(layout)[side].group
    const index = dockGroup === null ? 0 : (layout.groups[dockGroup]?.panels.length ?? 0)
    return Layouts.movePanel(layout, { panel, to: { _tag: 'Dock', side, index } })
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
    const into = openTarget(model)
    const group = into === undefined ? undefined : model.layout.groups[into]
    const focused = group === undefined ? undefined : model.layout.panels[group.active]
    const target = message.panel === undefined ? (message.replace === true ? focused : undefined) : model.layout.panels[message.panel]
    if (target?.kind === message.kind)
      return commit(
        model,
        // The retargeted panel is shown, also when another area had the focus (a phone showing Usage).
        Layouts.activatePanel(
          Layouts.retargetPanel(model.layout, { panel: target.id, params: message.params, ...(message.title === undefined ? {} : { title: message.title }) }),
          { panel: target.id },
        ),
        [],
      )
    const id = Layouts.nextPanelId(model.layout)
    const layout = Layouts.openPanel(model.layout, {
      kind: message.kind,
      params: message.params,
      ...(message.title === undefined ? {} : { title: message.title }),
      to: message.to ?? (into === undefined ? { _tag: 'Root', edge: 'right' } : { _tag: 'Center', group: into }),
    })
    return commit(model, layout, [FocusSelector({ selector: tabSelector(id) })])
  }

  const pointerMoved = (model: Model, message: Extract<Message, { readonly _tag: 'PointerMoved' }>): Return => {
    const gesture = stepGesture(model.gesture, { type: 'move', x: message.x, y: message.y, target: message.target })
    const context = gesture.context
    const side = dockOfPath(context.path)
    if (gesture.value === 'resizing' && side !== undefined) {
      const start = context.startSizes[0] ?? 0
      const along = message.x - context.startX
      return { model: { ...model, gesture, layout: Layouts.resizeDock(model.layout, { side, width: side === 'left' ? start + along : start - along }) } }
    }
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
    const side = dockOfPath(context.path)
    if (model.gesture.value === 'resizing' && side !== undefined)
      return { model: { ...model, gesture, layout: Layouts.resizeDock(model.layout, { side, width: context.startSizes[0] ?? 0 }) } }
    if (model.gesture.value === 'resizing')
      return { model: { ...model, gesture, layout: Layouts.setSizes(model.layout, { path: context.path, sizes: context.startSizes }) } }
    if (model.gesture.value === 'movingFloat' && context.group !== null && context.startRect !== null)
      return { model: { ...model, gesture, layout: Layouts.moveFloating(model.layout, { group: context.group, rect: context.startRect }) } }
    return { model: { ...model, gesture } }
  }

  const bodyMessage = (model: Model, message: Extract<Message, { readonly _tag: 'GotBodyMessage' }>): Return => {
    const body = registry.loaded(message.body)
    if (body === undefined) return { model }
    // A body's event may ask for layout navigation instead of a State update (an island opening a thread).
    if (body.panelRequest !== undefined) {
      const event = Schema.decodeUnknownOption(Schema.Json)(message.message)
      const request = Option.isSome(event) ? body.panelRequest(event.value) : undefined
      if (request !== undefined) return open(model, Message.OpenedPanel({ kind: request.kind, params: request.params }))
    }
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
        return {
          model: { ...model, layout: singleInstances(upgrade(restored.layout)), stored: restored.states, states: {}, restored: true, notice, zen: null },
        }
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
        // A rail item is shown by its click (`ClickedRail`), which also collapses the dock it already shows.
        const group = Layouts.groupOf(model.layout, panel)
        const inDock = group !== undefined && Layouts.dockOf(model.layout, group.id) !== undefined
        const activated = inDock ? { model } : commit(model, Layouts.activatePanel(model.layout, { panel }))
        return { model: { ...activated.model, gesture: stepGesture(model.gesture, { type: 'pressTab', panel, x, y }), menu: null } }
      },
      ActivatedTab: ({ panel, focus }) =>
        commit({ ...model, menu: null }, Layouts.activatePanel(model.layout, { panel }), focus ? [FocusSelector({ selector: tabSelector(panel) })] : []),
      ClosedTab: ({ panel }) => {
        const closed = Layouts.closePanel(model.layout, { panel })
        // On a phone, closing the shown panel goes back to the one shown before it, not to its group neighbour.
        const back =
          model.phone && Layouts.activePanel(model.layout)?.id === panel ? model.recent.find(id => id !== panel && closed.panels[id] !== undefined) : undefined
        const layout = back === undefined ? closed : Layouts.activatePanel(closed, { panel: back })
        return commit({ ...model, menu: null }, layout, focusActiveTab(layout))
      },
      ClickedRail: ({ panel }) => {
        const group = Layouts.groupOf(model.layout, panel)
        const side = group === undefined ? undefined : Layouts.dockOf(model.layout, group.id)
        if (group === undefined || side === undefined) return { model }
        const shown = group.active === panel && !Layouts.docksOf(model.layout)[side].collapsed
        return commit(
          { ...model, menu: null },
          shown ? Layouts.toggleDock(model.layout, { side, collapsed: true }) : Layouts.activatePanel(model.layout, { panel }),
        )
      },
      ToggledDock: ({ side }) => commit({ ...model, menu: null }, Layouts.toggleDock(model.layout, { side })),
      PressedDockSplitter: ({ side, x, y }) => ({
        model: {
          ...model,
          gesture: stepGesture(model.gesture, {
            type: 'pressSplitter',
            path: dockPath[side],
            index: 0,
            x,
            y,
            sizes: [Layouts.docksOf(model.layout)[side].width],
          }),
        },
      }),
      NudgedDock: ({ side, delta }) => commit(model, Layouts.resizeDock(model.layout, { side, width: Layouts.docksOf(model.layout)[side].width + delta })),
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
        if (command === 'zen') return toggleZen({ ...model, menu: null })
        // A layout command waits until zen is left, so leaving restores the same layout.
        if (model.zen !== null) return { model }
        const layout = keyCommand(model.layout, command)
        return commit({ ...model, menu: null }, layout, layout === model.layout ? [] : focusActiveTab(layout))
      },
      ChoseGroupAction: ({ group, action }) => {
        if (action === 'zen') return toggleZen({ ...model, menu: null }, group)
        const focused = Layouts.focusGroup(model.layout, { group })
        const layout =
          action === 'close'
            ? Layouts.closeGroup(model.layout, { group })
            : action === 'toLeft' || action === 'toRight' || action === 'toMain'
              ? moveShown(model.layout, group, action)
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
      // A plugin reload unregisters and re-registers bodies, which drops their code from the registry. Forget the
      // keys it dropped: otherwise the placeholder sees `loaded`, asks for nothing, and the panel stays on Loading….
      ChangedKinds: ({ version }) => ({
        model: { ...model, kinds: version, loaded: model.loaded.filter(key => registry.loaded(key) !== undefined) },
      }),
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
        return { model: { ...model, layout: fresh.layout, stored: fresh.states, states: {}, menu: null, zen: null, revision: model.revision + 1 } }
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
        model: {
          ...model,
          layout: singleInstances(upgrade(document.layout)),
          stored: document.states,
          states: {},
          menu: null,
          zen: null,
          revision: model.revision + 1,
        },
      }),
      FocusedElement: () => ({ model }),
    })
}

/**
 * Zen stays while its panel is open and the shown panel is it or unchanged (a retargeted thread); opening or showing
 * another panel leaves it.
 */
const stillZen = (model: Model, layout: Layout): string | null => {
  if (model.zen === null || layout.panels[model.zen] === undefined) return null
  const shown = Layouts.activePanel(layout)?.id
  return shown === model.zen || shown === Layouts.activePanel(model.layout)?.id ? model.zen : null
}

/** The shown panel goes first, after the one shown before it, so a first switch already has a way back; closed ones drop. */
const remember = (recent: ReadonlyArray<string>, before: string | undefined, after: string | undefined, layout: Layout) =>
  [after, before, ...recent]
    .filter((id): id is string => id !== undefined && layout.panels[id] !== undefined)
    .filter((id, index, all) => all.indexOf(id) === index)
    .slice(0, 16)

const branchAt = (root: SplitNode | null, path: ReadonlyArray<number>) => {
  const node = path.reduce<SplitNode | null>((current, index) => (current?._tag === 'Branch' ? (current.children[index]?.node ?? null) : null), root)
  return node?._tag === 'Branch' ? node : undefined
}

const branchSizes = (layout: Layout, path: ReadonlyArray<number>): ReadonlyArray<number> => branchAt(layout.root, path)?.children.map(child => child.size) ?? []
