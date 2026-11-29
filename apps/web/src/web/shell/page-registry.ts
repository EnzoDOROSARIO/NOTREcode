import { createRegistry } from '@maocode/docklayout/ui/body'
import { ShellLayout, type ShellRegistry } from './shell-layout.ts'

/**
 * The page's one registry of panel kinds and slot items: the shell's own kinds, the islands that open as panels, and
 * what plugins contribute once connected. The entry mounts the root on it; the shell actions and the WebMCP glue read
 * the kinds it holds when they list them.
 */
export const pageRegistry: ShellRegistry = createRegistry()
ShellLayout.registerKinds(pageRegistry)
