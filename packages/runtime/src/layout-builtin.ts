import { Schema } from 'effect'
import { builtin, type BuiltinPlugin } from './builtins.ts'

/**
 * The layout (`docklayout.*`, `docklayout.presets.*`) and the UI plugins contribute (`ui.contributions`,
 * `ui.module`). On by default: it creates two small SQLite tables once and does nothing until a client reads or saves
 * a layout. Imported lazily, so a boot that never serves a UI evaluates only the contracts it lists.
 */
/**
 * Built-in plugins that ship a `ui/` folder, by plugin id → package. `ui.module` serves files only under a known root,
 * so each built-in with UI files is listed here; its folder is the package root, resolved where the runtime runs.
 */
const uiPackages = {
  backlog: '@maocode/backlog',
  'task-collab': '@maocode/task-collab',
  'agent-mail': '@maocode/agent-mail',
  members: '@maocode/members',
} as const

/** A package whose entry cannot be resolved (a bundled CLI without it) has no root: `ui.module` then says so. */
const packageRoot = (specifier: string): ReadonlyArray<string> => {
  try {
    return [decodeURIComponent(new URL('..', import.meta.resolve(specifier)).pathname).replace(/\/$/u, '')]
  } catch {
    return []
  }
}

const builtinUiRoots = (): Record<string, string> =>
  Object.fromEntries(Object.entries(uiPackages).flatMap(([id, specifier]) => packageRoot(specifier).map(root => [id, root])))

export const layoutBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'docklayout',
    description: 'Dockable panel layouts per device and named presets, and the UI contributions (panel kinds, slot items) plugins declare.',
    enabledByDefault: true,
    config: Schema.Struct({}),
    manifest: { name: 'Docklayout', capabilities: { operations: ['docklayout.*', 'ui.*'], permissions: [] } },
    load: async () => [(await import('@maocode/docklayout/plugin')).layoutPlugin({ uiRoots: builtinUiRoots() })],
  })
