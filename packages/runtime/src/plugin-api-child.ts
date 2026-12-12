import { loadPlugin } from './plugin-loaders.gen.ts'

/**
 * The plugin API a bundled CLI hands its isolated child, as one file (`dist/isolation/plugin-api.mjs`, written by
 * `apps/cli/build.ts`). A bundle inlined the packages, so it has no per-package file to name in the child's argv: this
 * file answers every specifier instead, and `isolate-runner` asks it before falling back to a module's own exports.
 *
 * Every loader is a bare specifier on purpose: the child is a separate process, so it resolves them from the installation
 * it runs in (never a second copy inlined here). The list is the same one `plugin-api-modules.ts` hands a host that loads
 * plugin files in its own process; `plugin-api-child.test.ts` fails when the two drift.
 */
const loaders = new Map<string, () => Promise<object>>([
  ['@notrecode/kernel', () => import('@notrecode/kernel')],
  ['@notrecode/mcp', () => loadPlugin('@notrecode/mcp')],
  ['@notrecode/mcp/contracts', () => import('@notrecode/mcp/contracts')],
  ['@notrecode/runtime', () => import('@notrecode/runtime')],
  ['@notrecode/docklayout/contracts', () => import('@notrecode/docklayout/contracts')],
  ['@notrecode/runtime-contracts/ui', () => import('@notrecode/runtime-contracts/ui')],
  ['@notrecode/docklayout/serve-ui', () => import('@notrecode/docklayout/serve-ui')],
  ['effect', () => import('./plugin-api-effect.ts')],
  ['effect/process', () => import('effect/process')],
  ['effect/encoding', () => import('effect/encoding')],
  ['effect/sql', () => import('effect/sql')],
  ['@effect/platform-node/NodeSocket', () => import('@effect/platform-node/NodeSocket')],
  ['@notrecode/storage', () => import('@notrecode/storage')],
  ['@notrecode/tools-core/workspace', () => import('@notrecode/tools-core/workspace')],
  ['@notrecode/runtime-contracts/http-streams', () => import('@notrecode/runtime-contracts/http-streams')],
  ['@notrecode/runtime-contracts/page-commands', () => import('@notrecode/runtime-contracts/page-commands')],
  ['@notrecode/runtime-contracts/redacted-string', () => import('@notrecode/runtime-contracts/redacted-string')],
  ['@notrecode/runtime-contracts/secrets', () => import('@notrecode/runtime-contracts/secrets')],
])

/** The specifiers this file answers: the drift the test guards. */
export const specifiers: ReadonlyArray<string> = [...loaders.keys()]

/** The module one plugin import gets, or `undefined` when this file provides no API under that specifier. */
export const load = (specifier: string) => loaders.get(specifier)?.()
