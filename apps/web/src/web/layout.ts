import { browserStore, createRegistry, kernelStore, type Layout, makeLayout, LayoutStore, type LayoutStoreShape, type Params } from '@maocode/docklayout'
import { Effect, Layer } from 'effect'
import { icon } from './icons.ts'
import { KernelClient } from './kernel-client.ts'

/**
 * The shell's layout (`@maocode/docklayout`): the main area is a layout of panels instead of one fixed column. The
 * shell registers its own kinds here and draws them with `panelView` (their state stays in the shell's Bundles);
 * plugins register more kinds and slot items on the same registry (`thread.header.actions` is drawn in the thread
 * header). The layout's update, view, drag and keyboard code load after the first paint (`Bundle.lazy`).
 */
export const registry = createRegistry<KernelClient>()

/** The panel kinds the shell draws itself. */
export const shellKinds = { thread: 'thread', usage: 'usage', traces: 'traces' } as const

/** The thread a thread tab shows; `''` is the new-thread page. */
export const threadOf = (panel: { readonly params: Params }): string => {
  const threadId = panel.params['threadId']
  return typeof threadId === 'string' ? threadId : ''
}

// One tab per thread: opening a thread that has a tab focuses it (`instanceKey`), and a sidebar pick retargets the
// focused thread tab unless asked for a new one (middle click, Ctrl/⌘+Enter).
registry.registerKind({ id: shellKinds.thread, title: 'Thread', icon: h => icon('chat', h, 'sm'), instanceKey: params => threadOf({ params }) })
registry.registerKind({ id: shellKinds.usage, title: 'Usage', icon: h => icon('clock', h, 'sm'), multiple: false })
registry.registerKind({ id: shellKinds.traces, title: 'Traces', icon: h => icon('search', h, 'sm'), multiple: false })

/** The slot plugins contribute header actions to; each item gets `{ threadId }`. */
export const threadHeaderSlot = 'thread.header.actions'

/**
 * One group holding the thread panel. Spelled out rather than built with `openPanel`, so the layout operations stay in
 * the layout's lazy body instead of the page's entry chunk.
 */
const defaultLayout: Layout = {
  root: { _tag: 'Leaf', group: 'g1' },
  groups: { g1: { id: 'g1', panels: ['p1'], active: 'p1' } },
  panels: { p1: { id: 'p1', kind: shellKinds.thread, params: { threadId: '' } } },
  floating: [],
  active: 'g1',
  maximized: null,
  seq: 2,
}

export const { Panels } = makeLayout({ registry, defaultDocument: () => ({ version: 2, layout: defaultLayout, states: {} }) })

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

export const layoutStoreLayer = Layer.effect(
  LayoutStore,
  KernelClient.use(client =>
    Effect.sync(() =>
      LayoutStore.of(withBrowserFallback(kernelStore({ device: deviceId(globalThis.localStorage), invoke: client.invoke }), globalThis.localStorage)),
    ),
  ),
)
