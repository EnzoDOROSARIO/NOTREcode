import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel, withInvocation } from '@maocode/kernel'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { parseSync, Visitor } from 'oxc-parser'
import { fsRead } from '../src/contracts.ts'
import { toolsCoreFsPlugin } from '../src/fs-plugin.ts'
import { agentIn } from './harness.ts'

/**
 * `toolsCoreFsPlugin` is the file-only half of tools-core: the instant help page boots it in a browser tab over a
 * `FileSystemDirectoryHandle`, where there is no process to spawn. Two claims need proof: the kernel it builds serves
 * the file tools and only those (`shell.*` is not registered at all, not registered-and-failing), and the module graph
 * behind `@maocode/tools-core/fs` reaches nothing Node-only — Vite only warns "externalized for browser compatibility"
 * and the page breaks at run time. The walk reuses the guard `packages/transport/test/browser-safe-server.test.ts` puts
 * on the transport's `/server` entry.
 */
const threadA = agentIn('thread-a')

describe('toolsCoreFsPlugin', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect('serves fs.write then fs.read over a workspace root, with no shell tool registered', () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'tools-core-fs-' })
        const kernel = yield* makeKernel([toolsCoreFsPlugin({ root })])

        yield* kernel.invokeEncoded('fs.write', { path: 'notes/a.md', content: '# hi\n' }).pipe(withInvocation(threadA))
        const read = yield* kernel.invoke(fsRead, { path: 'notes/a.md' }).pipe(withInvocation(threadA))
        assert.strictEqual(read.content, '1: # hi')

        // Not "registered but refusing": the operation does not exist in this generation, as on the page.
        const shell = yield* Effect.flip(kernel.invokeEncoded('shell.run', { command: 'true' }))
        assert.strictEqual(shell._tag, 'ResolutionError')
        assert.isTrue(shell._tag === 'ResolutionError' && shell.kind === 'UnknownOperation')
        assert.deepStrictEqual(
          (yield* kernel.operations).map(operation => operation.id).filter(id => id.startsWith('shell.')),
          [],
        )
      }),
    )
  })

  it.layer(NodeServices.layer)(it => {
    it.effect(
      'the `/fs` entry imports nothing Node-only, so a page can boot it',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const repository = path.dirname(path.dirname(path.dirname(path.dirname(yield* path.fromFileUrl(new URL(import.meta.url))))))
          const index = yield* workspaceIndex(repository)
          const graph = yield* graphOf({ entry: path.join(repository, 'plugins', 'tools-core', 'src', 'fs-plugin.ts'), index })

          assert.isAtLeast(graph.modules.length, 4, 'the walk found no modules: check the entry path')
          for (const { from, specifier } of graph.specifiers) {
            assert.notMatch(specifier, /^node:/u, `${path.relative(repository, from)} imports ${specifier}, which a browser cannot load`)
            assert.isFalse(nodeOnly.has(specifier), `${path.relative(repository, from)} imports ${specifier}, which needs Node`)
          }

          // A bare import in the graph must be one somebody reviewed as browser-safe.
          assert.deepStrictEqual(
            graph.externals.filter(external => !browserSafe.has(external)),
            [],
            'unreviewed browser imports: add each to `browserSafe` with why it is browser-safe',
          )

          // Node globals arrive without an import: reject their use in code (prose may name them).
          for (const module of graph.modules) {
            assert.deepStrictEqual(
              nodeGlobalsOf(yield* fs.readFileString(module), module),
              [],
              `${path.relative(repository, module)} uses a Node global a browser does not have`,
            )
          }

          // The shell half is what the guard is really about: `fs-plugin.ts` must not reach `shell.ts`'s Node imports.
          assert.notInclude(
            graph.modules.map(module => path.relative(repository, module)),
            path.join('plugins', 'tools-core', 'src', 'shell.ts'),
          )
        }),
      // Reads and parses the entry's graph, the kernel's included.
      10_000,
    )

    it.effect('`/fs` points at the file-only plugin, and the root entry keeps the shell plugin', () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const repository = path.dirname(path.dirname(path.dirname(path.dirname(yield* path.fromFileUrl(new URL(import.meta.url))))))
        const manifest = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(PackageManifest))(
          yield* fs.readFileString(path.join(repository, 'plugins', 'tools-core', 'package.json')),
        )
        assert.deepStrictEqual(manifest.exports, {
          '.': './src/index.ts',
          './contracts': './src/contracts.ts',
          './fs': './src/fs-plugin.ts',
          './patch': './src/patch.ts',
          './workspace': './src/workspace.ts',
        })

        const root = yield* Effect.promise(() => import('../src/index.ts'))
        assert.isFunction(root.toolsCorePlugin)
        assert.isFunction(root.approvalsPlugin)
        assert.isDefined(root.ShellJobs)

        const files = yield* Effect.promise(() => import('../src/fs-plugin.ts'))
        assert.isFunction(files.toolsCoreFsPlugin)
        // The file-only entry carries no shell surface: importing it in a page must not load the process services.
        assert.notInclude(Object.keys(files), 'ShellJobs')
        assert.notInclude(Object.keys(files), 'toolsCorePlugin')
      }),
    )
  })
})

/** Bare specifiers the browser build may resolve. Add one only with the reason it is browser-safe. */
const browserSafe = new Set([
  'effect',
  // Contract fingerprints hash with `Digest.layerWebCrypto`: the global WebCrypto every supported runtime has.
  'effect/crypto',
  '@maocode/kernel',
])

/** Node-only packages a plausible edit would pull in: the platform layer, the socket library, and the server-side ones. */
const nodeOnly = new Set(['@effect/platform-node', 'ws', '@maocode/host', '@maocode/inbox', '@maocode/runtime', '@maocode/plugin-host'])

/** Node globals a browser does not have. */
const globalNames = new Set(['process', 'Buffer', 'require'])

/** The Node globals a module's *code* uses, from the AST: prose names "this process" and properties named `process` are not the global. */
const nodeGlobalsOf = (source: string, file: string) => {
  const identifiers: Array<unknown> = []
  const names: Array<string> = []
  const nonGlobals = new Set<unknown>()
  const visitor = new Visitor({
    Identifier: node => {
      if (!globalNames.has(node.name)) return
      identifiers.push(node)
      names.push(node.name)
    },
    Property: node => nonGlobals.add(node.key),
    MemberExpression: node => {
      if (!node.computed) nonGlobals.add(node.property)
    },
  })
  visitor.visit(parseSync(file, source).program)
  const found = new Set<string>()
  for (const [index, identifier] of identifiers.entries()) {
    const name = names[index]
    if (name !== undefined && !nonGlobals.has(identifier)) found.add(name)
  }
  return [...found]
}

const specifiersOf = (source: string, file: string) => {
  const specifiers: Array<string> = []
  const push = (specifier: string) => {
    if (specifier !== '') specifiers.push(specifier)
  }
  const visitor = new Visitor({
    // A type-only import is erased at run time and cannot pull a Node module into the page.
    ImportDeclaration: node => {
      if (node.importKind !== 'type') push(node.source.value)
    },
    ExportNamedDeclaration: node => {
      if (node.exportKind !== 'type' && node.source !== null) push(node.source.value)
    },
    ExportAllDeclaration: node => {
      if (node.exportKind !== 'type') push(node.source.value)
    },
    ImportExpression: node => {
      if (node.source.type === 'Literal' && typeof node.source.value === 'string') push(node.source.value)
    },
  })
  visitor.visit(parseSync(file, source).program)
  return specifiers
}

interface WorkspaceIndex {
  readonly directory: string
  readonly exports: ReadonlyMap<string, string>
}

const PackageManifest = Schema.Struct({
  name: Schema.optionalKey(Schema.String),
  exports: Schema.optionalKey(Schema.Union([Schema.String, Schema.Record(Schema.String, Schema.Json)])),
})

/** `@maocode/x` and `@maocode/x/sub` → the workspace package's directory, from its own `package.json` `name`. */
const workspaceIndex = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const index = new Map<string, WorkspaceIndex>()
    for (const group of ['packages', 'plugins', 'apps', 'deploy']) {
      const entries = yield* fs.readDirectory(path.join(root, group)).pipe(Effect.orElseSucceed(() => []))
      for (const entry of entries) {
        const directory = path.join(root, group, entry)
        const raw = yield* fs.readFileString(path.join(directory, 'package.json')).pipe(Effect.orElseSucceed(() => ''))
        if (raw === '') continue
        const manifest = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(PackageManifest))(raw).pipe(Effect.orElseSucceed(() => undefined))
        if (manifest === undefined || manifest.name === undefined) continue
        const exports = new Map<string, string>()
        if (typeof manifest.exports === 'string') exports.set('.', manifest.exports)
        else if (manifest.exports !== undefined)
          for (const [key, value] of Object.entries(manifest.exports)) if (typeof value === 'string') exports.set(key, value)
        index.set(manifest.name, { directory, exports })
      }
    }
    return index
  })

interface Graph {
  readonly modules: ReadonlyArray<string>
  readonly specifiers: ReadonlyArray<{ readonly from: string; readonly specifier: string }>
  readonly externals: ReadonlyArray<string>
}

const graphOf = (options: { readonly entry: string; readonly index: ReadonlyMap<string, WorkspaceIndex> }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const firstExisting = (candidates: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        for (const candidate of candidates) if (yield* fs.exists(candidate)) return candidate
        return candidates[0] ?? ''
      })
    const modules = new Set<string>()
    const specifiers: Array<{ readonly from: string; readonly specifier: string }> = []
    const externals = new Set<string>()
    const queue = [options.entry]
    while (queue.length > 0) {
      const module = queue.pop()
      if (module === undefined || modules.has(module)) continue
      modules.add(module)
      const source = yield* fs.readFileString(module)
      for (const specifier of specifiersOf(source, module)) {
        specifiers.push({ from: module, specifier })
        if (specifier.startsWith('.')) {
          const resolved = path.resolve(path.dirname(module), specifier)
          queue.push(yield* firstExisting([resolved, `${resolved}.ts`, path.join(resolved, 'index.ts')]))
          continue
        }
        const segments = specifier.split('/')
        const name = specifier.startsWith('@') ? segments.slice(0, 2).join('/') : segments[0]
        const workspace = name === undefined ? undefined : options.index.get(name)
        if (name === undefined || workspace === undefined) {
          externals.add(specifier)
          continue
        }
        const rest = specifier.slice(name.length + 1)
        const target = workspace.exports.get(rest === '' ? '.' : `./${rest}`) ?? workspace.exports.get('.')
        if (target === undefined) {
          externals.add(specifier)
          continue
        }
        queue.push(path.join(workspace.directory, target))
      }
    }
    return { modules: [...modules].sort(), specifiers, externals: [...externals].sort() } satisfies Graph
  })
