import { NodeServices } from '@effect/platform-node'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { parseSync } from 'oxc-parser'

/**
 * `packages/sdk/README.md` says the `@maocode/sdk/client` entry is browser-safe ("no Node module is imported; the global
 * `WebSocket` is used"), and nothing checked it. This walks the entry's import graph over the modules this repository
 * owns and fails on the first thing a browser cannot run: a `node:` builtin, a Node-only package, or a Node global.
 *
 * The periodic `sdk/browser-bundle` check bundles the same entry with a real bundler; this test is the cheap guard that
 * runs with every `pnpm test`.
 */

/**
 * Bare specifiers the browser build may resolve. Anything else is a decision, not an accident: add it here only with
 * the reason it is browser-safe (and a run of `pnpm run verify:periodic --only sdk/browser-bundle`).
 */
const browserSafe = new Set([
  'effect',
  'effect/socket',
  '@maocode/kernel',
  '@maocode/transport/client',
])

/** Node-only packages a plausible edit would pull in: the platform layer, the socket library, and the server-side ones. */
const nodeOnly = new Set([
  '@effect/platform-node',
  'ws',
  '@maocode/runtime',
  '@maocode/plugin-host',
  '@maocode/models',
  '@maocode/agent-loop',
  '@maocode/instructions',
  '@maocode/memory',
  '@maocode/mcp',
])

const sourceOf = (program: ReturnType<typeof parseSync>['program']) => {
  const specifiers: Array<{ readonly specifier: string; readonly typeOnly: boolean }> = []
  const visit = (node: unknown) => {
    if (node === null || typeof node !== 'object') return
    if (Array.isArray(node)) {
      for (const item of node) visit(item)
      return
    }
    const record = Object.fromEntries(Object.entries(node))
    const type = record['type']
    const source = record['source']
    const nodeType = typeof type === 'string' ? type : undefined
    const typeOnly = record['importKind'] === 'type' || record['exportKind'] === 'type'
    if (nodeType === 'ImportDeclaration' || nodeType === 'ExportNamedDeclaration' || nodeType === 'ExportAllDeclaration') {
      if (source !== null && typeof source === 'object' && typeof Reflect.get(source, 'value') === 'string')
        specifiers.push({ specifier: String(Reflect.get(source, 'value')), typeOnly })
    }
    if (nodeType === 'ImportExpression' && source !== null && typeof source === 'object' && typeof Reflect.get(source, 'value') === 'string')
      specifiers.push({ specifier: String(Reflect.get(source, 'value')), typeOnly: false })
    for (const [key, value] of Object.entries(record)) {
      if (key === 'parent' || key === 'loc' || key === 'range') continue
      visit(value)
    }
  }
  visit(program)
  return specifiers
}

/** `@maocode/x` and `@maocode/x/sub` → the workspace package's directory, from its own `package.json` `name`. */
const workspaceIndex = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const index = new Map<string, { readonly directory: string; readonly exports: Record<string, string> }>()
    for (const group of ['packages', 'plugins', 'apps', 'deploy']) {
      const entries = yield* fs.readDirectory(path.join(root, group)).pipe(Effect.orElseSucceed(() => []))
      for (const entry of entries) {
        const directory = path.join(root, group, entry)
        const raw = yield* fs.readFileString(path.join(directory, 'package.json')).pipe(Effect.orElseSucceed(() => ''))
        if (raw === '') continue
        const decoded: unknown = yield* Effect.try(() => JSON.parse(raw)).pipe(Effect.orElseSucceed(() => undefined))
        if (decoded === null || typeof decoded !== 'object') continue
        const name = Reflect.get(decoded, 'name')
        if (typeof name !== 'string') continue
        const exportsField = Reflect.get(decoded, 'exports')
        const map: Record<string, string> = {}
        if (typeof exportsField === 'string') map['.'] = exportsField
        else if (exportsField !== null && typeof exportsField === 'object')
          for (const [key, value] of Object.entries(exportsField)) if (typeof value === 'string') map[key] = value
        index.set(name, { directory, exports: map })
      }
    }
    return index
  })

interface Graph {
  readonly modules: ReadonlyArray<string>
  readonly specifiers: ReadonlyArray<{ readonly from: string; readonly specifier: string }>
  readonly externals: ReadonlyArray<string>
}

const graphOf = (options: { readonly root: string; readonly entry: string; readonly index: Awaited<ReturnType<typeof workspaceIndex>> }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const modules = new Set<string>()
    const specifiers: Array<{ readonly from: string; readonly specifier: string }> = []
    const externals = new Set<string>()
    const queue = [options.entry]
    while (queue.length > 0) {
      const module = queue.pop()
      if (module === undefined || modules.has(module)) continue
      modules.add(module)
      const source = yield* fs.readFileString(module)
      for (const imported of sourceOf(parseSync(module, source).program)) {
        specifiers.push({ from: module, specifier: imported.specifier })
        // A type-only import is erased at run time and cannot pull a Node module into the page.
        if (imported.typeOnly) continue
        if (imported.specifier.startsWith('.')) {
          const resolved = path.resolve(path.dirname(module), imported.specifier)
          queue.push(yield* firstExisting(fs, [resolved, `${resolved}.ts`, path.join(resolved, 'index.ts')]))
          continue
        }
        const segments = imported.specifier.split('/')
        const name = imported.specifier.startsWith('@') ? segments.slice(0, 2).join('/') : segments[0]
        const workspace = name === undefined ? undefined : options.index.get(name)
        if (name === undefined || workspace === undefined) {
          externals.add(imported.specifier)
          continue
        }
        const rest = imported.specifier.slice(name.length + 1)
        const target = workspace.exports[rest === '' ? '.' : `./${rest}`] ?? workspace.exports['.']
        if (target === undefined) {
          externals.add(imported.specifier)
          continue
        }
        queue.push(path.join(workspace.directory, target))
      }
    }
    return { modules: [...modules].sort(), specifiers, externals: [...externals].sort() } satisfies Graph
  })

const firstExisting = (fs: FileSystem.FileSystem, candidates: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    for (const candidate of candidates) if (yield* fs.exists(candidate)) return candidate
    return candidates[0] ?? ''
  })

const root = (path: Path.Path) => path.fromFileUrl(new URL('../../..', import.meta.url))

describe('sdk browser entry', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect(
      'the `/client` entry imports nothing Node-only, and its browser-safe imports are exactly the reviewed ones',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const repository = yield* root(path)
          const index = yield* workspaceIndex(repository)
          const entry = path.join(repository, 'packages', 'sdk', 'src', 'remote.ts')
          const graph = yield* graphOf({ root: repository, entry, index })

          assert.isAtLeast(graph.modules.length, 4, 'the walk found no modules: check the entry path')
          for (const { from, specifier } of graph.specifiers) {
            assert.notMatch(specifier, /^node:/u, `${path.relative(repository, from)} imports ${specifier}, which a browser cannot load`)
            assert.isFalse(nodeOnly.has(specifier), `${path.relative(repository, from)} imports ${specifier}, which needs Node`)
          }

          // A bare import in the graph must be one somebody reviewed as browser-safe.
          for (const external of graph.externals) assert.isTrue(browserSafe.has(external), `unreviewed browser import ${external}`)

          // Node globals arrive without an import: reject their use too.
          for (const module of graph.modules) {
            const source = yield* fs.readFileString(module)
            for (const global of ['process.', 'Buffer.', 'require('])
              assert.notInclude(source, global, `${path.relative(repository, module)} uses ${global}, which a browser does not have`)
          }
        }),
      // Reads ~10 modules and parses each.
      10_000,
    )
  })
})
