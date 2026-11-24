import { browserStore, createRegistry, type Layout, makeLayout, LayoutStore } from '@maocode/layout'
import { Layer } from 'effect'
import { icon } from './icons.ts'
import type { KernelClient } from './kernel-client.ts'

/**
 * The shell's layout (`@maocode/layout`): the main area is a layout of panels instead of one fixed column. The
 * shell registers its own kinds here and draws them with `panelView` (their state stays in the shell's Bundles);
 * plugins register more kinds and slot items on the same registry (`thread.header.actions` is drawn in the thread
 * header). The layout's update, view, drag and keyboard code load after the first paint (`Bundle.lazy`).
 */
export const registry = createRegistry<KernelClient>()

/** The panel kinds the shell draws itself. */
export const shellKinds = { thread: 'thread', usage: 'usage', traces: 'traces' } as const

registry.registerKind({ id: shellKinds.thread, title: 'Thread', icon: h => icon('panel', h, 'sm'), multiple: false })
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
  panels: { p1: { id: 'p1', kind: shellKinds.thread, params: {} } },
  floating: [],
  active: 'g1',
  maximized: null,
  seq: 2,
}

export const { Panels } = makeLayout({ registry, defaultDocument: () => ({ version: 2, layout: defaultLayout, states: {} }) })

/** The layout persists per browser; a kernel-backed store (`kernelStore`) can replace it to follow the user across devices. */
export const layoutStoreLayer = Layer.sync(LayoutStore, () => browserStore({ key: 'maocode.layout', storage: globalThis.localStorage }))
