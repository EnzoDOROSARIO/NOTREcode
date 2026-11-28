import {
  browserStore,
  createRegistry,
  kernelStore,
  type Layout,
  type LayoutDocument,
  makeLayout,
  LayoutStore,
  type LayoutStoreShape,
  type Params,
} from '@maocode/docklayout'
import { Effect, Layer, Option } from 'effect'
import type { IslandEntry } from './effect-ui/islands.ts'
import { islands } from './effect-ui/islands.ts'
import { icon } from './icons.ts'
import { applyThreadUrl, threadUrlPatch } from './layout-url.ts'
import { KernelClient } from './kernel-client.ts'
import { PageUrl } from './ui/url.ts'
import { viewer } from './viewer.ts'

/**
 * The shell's layout (`@maocode/docklayout`): the main area is a layout of panels instead of one fixed column. The
 * shell registers its own kinds here and draws them with `panelView` (their state stays in the shell's Bundles);
 * plugins register more kinds and slot items on the same registry (`thread.header.actions` is drawn in the thread
 * header). The layout's update, view, drag and keyboard code load after the first paint (`Bundle.lazy`).
 */
export const registry = createRegistry<KernelClient>()

/** The panel kinds the shell draws itself. */
export const shellKinds = { thread: 'thread', threads: 'threads', usage: 'usage', traces: 'traces', settings: 'settings' } as const

/** The thread a thread tab shows; `''` is the new-thread page. */
export const threadOf = (panel: { readonly params: Params }): string => {
  const threadId = panel.params['threadId']
  return typeof threadId === 'string' ? threadId : ''
}

// One tab per thread: opening a thread that has a tab focuses it (`instanceKey`), and a sidebar pick retargets the
// focused thread tab unless asked for a new one (middle click, Ctrl/⌘+Enter).
// Every New thread tab is its own draft; a thread has one tab.
registry.registerKind({
  id: shellKinds.thread,
  title: 'Thread',
  icon: h => icon('chat', h, 'sm'),
  instanceKey: params => {
    const threadId = threadOf({ params })
    return threadId === '' ? undefined : threadId
  },
})
registry.registerKind({ id: shellKinds.usage, title: 'Usage', icon: h => icon('clock', h, 'sm'), multiple: false })
registry.registerKind({ id: shellKinds.traces, title: 'Traces', icon: h => icon('search', h, 'sm'), multiple: false })
// The thread list: the left sidebar's first item by default, but a panel like any other (drag it into the main area).
registry.registerKind({ id: shellKinds.threads, title: 'Threads', icon: h => icon('threads', h, 'sm'), multiple: false })
// Settings opens as a dialog; "Open as tab" makes it this panel, which splits, moves and docks like the others.
registry.registerKind({ id: shellKinds.settings, title: 'Settings', icon: h => icon('settings', h, 'sm'), multiple: false })

/**
 * Registers a panel kind per island that opens as a panel (`effect-ui/islands.ts`): a parameterized view opens one tab
 * per param set (`multiple`), a view without params one. A Settings island is a tab, not a kind, so it registers none.
 */
export const registerIslandKinds = (entries: ReadonlyArray<IslandEntry>): void => {
  for (const entry of entries) {
    if (entry.place !== 'panel') continue
    registry.registerKind({ id: entry.id, title: entry.label, icon: entry.icon, multiple: entry.params !== undefined })
  }
}

registerIslandKinds(islands)

/** The slot plugins contribute header actions to; each item gets `{ threadId }`. */
export const threadHeaderSlot = 'thread.header.actions'

const leftDock = { collapsed: false, width: 280 } as const
const rightDock = { group: null, collapsed: false, width: 320 } as const

/**
 * The left sidebar's rail holds Threads, Usage and Traces (the thread list shown), the main area the new-thread page. Spelled out
 * rather than built with `openPanel`, so the layout operations stay in the layout's lazy body instead of the page's
 * entry chunk.
 */
const defaultLayout: Layout = {
  root: { _tag: 'Leaf', group: 'g1' },
  groups: { g1: { id: 'g1', panels: ['p1'], active: 'p1' }, g2: { id: 'g2', panels: ['p2', 'p3', 'p4'], active: 'p2' } },
  panels: {
    p1: { id: 'p1', kind: shellKinds.thread, params: { threadId: '' } },
    p2: { id: 'p2', kind: shellKinds.threads, params: {} },
    p3: { id: 'p3', kind: shellKinds.usage, params: {} },
    p4: { id: 'p4', kind: shellKinds.traces, params: {} },
  },
  floating: [],
  active: 'g1',
  maximized: null,
  docks: { left: { ...leftDock, group: 'g2' }, right: rightDock },
  seq: 5,
}

/**
 * A layout saved before the sidebar was a dock (no `docks`): the thread list goes into the left sidebar, as it was
 * drawn then. A later layout keeps what the user did, a closed or moved thread list included.
 */
const upgrade = (layout: Layout): Layout => {
  if (layout.docks !== undefined) return layout
  const group = `g${layout.seq}`
  const panel = `p${layout.seq + 1}`
  return {
    ...layout,
    groups: { ...layout.groups, [group]: { id: group, panels: [panel], active: panel } },
    panels: { ...layout.panels, [panel]: { id: panel, kind: shellKinds.threads, params: {} } },
    docks: { left: { ...leftDock, group }, right: rightDock },
    seq: layout.seq + 2,
  }
}

const defaultDocument = (): LayoutDocument => ({ version: 2, layout: defaultLayout, states: {} })

export const { Panels } = makeLayout({ registry, defaultDocument, upgrade })

const deviceKey = 'maocode.device'
const legacyKey = 'maocode.layout'

/** This browser profile's device id: minted once, kept in `localStorage`; layouts are saved per device. */
const deviceId = (storage: Storage): string => {
  const known = storage.getItem(deviceKey)
  if (known !== null && /^[A-Za-z0-9._-]{1,128}$/.test(known)) return known
  // getRandomValues, not randomUUID: a phone opening the app over plain HTTP on the LAN is not a secure context.
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(12))
  const minted = `web-${Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')}`
  storage.setItem(deviceKey, minted)
  return minted
}

/**
 * The layout lives in the kernel (`docklayout.*`, per device, presets per user), so every channel sees it and a
 * reinstalled browser profile restores its presets. A layout an older build kept in `localStorage` is read once when
 * the device has none on the server; the next change saves it to the kernel and the browser copy is dropped.
 */
const withBrowserFallback = (kernel: LayoutStoreShape, storage: Storage): LayoutStoreShape => {
  const legacy = browserStore({ key: legacyKey, storage })
  return {
    ...kernel,
    load: kernel.load.pipe(Effect.flatMap(document => (document !== null || storage.getItem(legacyKey) === null ? Effect.succeed(document) : legacy.load))),
    save: document => kernel.save(document).pipe(Effect.tap(() => Effect.sync(() => storage.removeItem(legacyKey)))),
  }
}

/**
 * The URL carries the open thread and its panel (`?thread=…&panel=…`, plans/plugin-ui.md K, QA #25): a load applies
 * the link's state to the restored layout, and every save writes the focused thread back. The patch uses
 * `replaceState`, so a tab click is not a back-button step; the search box patches its own `q` beside it.
 */
const withThreadUrl = (kernel: LayoutStoreShape): LayoutStoreShape => ({
  ...kernel,
  load: kernel.load.pipe(
    Effect.map(document => {
      if (typeof globalThis.location === 'undefined') return document
      const search = globalThis.location.search
      if (document !== null) return applyThreadUrl(document, search)
      const fallback = defaultDocument()
      const applied = applyThreadUrl(fallback, search)
      return applied === fallback ? null : applied
    }),
  ),
  save: document => kernel.save(document).pipe(Effect.tap(() => Effect.sync(() => PageUrl.writeParams(threadUrlPatch(document))))),
})

export const layoutStoreLayer = Layer.effect(
  LayoutStore,
  KernelClient.use(client =>
    Effect.sync(() => {
      const storage = globalThis.localStorage
      // A guest's layout is this browser's: `@guest` has no `docklayout.set` (an invitation guest reads the installation,
      // it never writes it), so the server would refuse every save and the page would repeat a "not saved" notice. It
      // lives under the guest's own participant, so two people in one browser profile keep their own arrangement.
      const store = Option.match(viewer.participant, {
        onNone: () => withBrowserFallback(kernelStore({ device: deviceId(storage), invoke: client.invoke }), storage),
        onSome: participant =>
          participant.startsWith('guest:')
            ? browserStore({ key: `${legacyKey}.${participant}`, storage })
            : withBrowserFallback(kernelStore({ device: deviceId(storage), invoke: client.invoke }), storage),
      })
      return LayoutStore.of(withThreadUrl(store))
    }),
  ),
)
