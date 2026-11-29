// What a shell imports at boot: the registry, the kernel store, the layout part and its view.
export { createRegistry } from '../src/ui/body.ts'
export { kernelStore, LayoutStore } from '../src/store.ts'
export { layoutCommands, makeLayoutPart } from '../src/ui/update.ts'
export { makeLayoutView } from '../src/ui/view.ts'
