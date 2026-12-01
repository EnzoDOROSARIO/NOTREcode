#!/usr/bin/env node
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, FileSystem, Path, Schema, Stdio } from 'effect'
import { build } from 'rolldown'
import { bundleExternals } from '../build-externals.ts'
import { classifyDependencies, type DependencyClass, dependencyRow, dependencyVerdicts } from './dependencies.ts'
import { type ClassifiedImport, CompositionImports, type ImportKind } from './imports.ts'
import { CompositionWorkspace } from './workspace.ts'

/**
 * `node tooling/composition/inventory.ts [--markdown] [--no-graph]`.
 *
 * What `apps/cli/src` and `packages/runtime/src` import from each `@maocode` package, classified as the composition plan
 * asks: type-only, contract, runtime code, test kit, or built-in registry — and, for runtime code, whether the import is a
 * static module edge or a row of a loader table. Then the size of the graph those imports build: the reviewed imports
 * are one thing, the release bundle is another, and the plan's target — a core that assembles plugins from a distribution
 * manifest — has to be argued on the second.
 *
 * The graph comes from a real rolldown build of `apps/cli/src/main.ts` with the shipped build's externals and module
 * split (`apps/cli/build.ts`), so its chunk and module counts are the bundle's, not an estimate from source files. Every
 * number is a measurement of this checkout: rerun it rather than quoting the work plan.
 */

const usage = `node tooling/composition/inventory.ts [--markdown] [--no-graph]

Prints the @maocode imports of apps/cli/src and packages/runtime/src by kind and package, whether each plugin runtime
import is a static module edge or a dynamic load, the runtime imports allow.json reviews, and the import graph of the
CLI's entry chunk from a rolldown build.
--markdown  print markdown tables instead of aligned text (for plans/work/composition.md)
--no-graph  skip the bundle: the classification tables only`

/** The kinds, in the order a table should read them: erased first, then core API, then what a distribution owns. */
const kinds: ReadonlyArray<ImportKind> = ['type-only', 'contract', 'built-in registry', 'runtime', 'test-kit']

/** An argument this tool does not take: usage, whose way back is the usage text itself. */
class UsageError extends Schema.TaggedError<UsageError>()('UsageError', { message: Schema.String, hint: Schema.String }) {}

/** A rolldown build that refused the CLI's entry: a syntax or resolve error, a failure a person fixes, not a defect. */
class InventoryFailed extends Schema.TaggedError<InventoryFailed>()('InventoryFailed', { message: Schema.String, hint: Schema.String }) {}

const bytes = (count: number): string => (count >= 1024 * 1024 ? `${(count / (1024 * 1024)).toFixed(1)} MiB` : `${(count / 1024).toFixed(1)} KiB`)

/** One table, as aligned text or as markdown, so one run feeds both the terminal and the work plan. */
const table = (options: { readonly head: ReadonlyArray<string>; readonly rows: ReadonlyArray<ReadonlyArray<string>>; readonly markdown: boolean }) => {
  if (options.markdown) {
    const line = `| ${options.head.join(' | ')} |`
    const rule = `| ${options.head.map((_, index) => (index === 0 ? '---' : '---:')).join(' | ')} |`
    return [line, rule, ...options.rows.map(row => `| ${row.join(' | ')} |`)].join('\n')
  }
  const widths = options.head.map((cell, index) => Math.max(cell.length, ...options.rows.map(row => (row[index] ?? '').length)))
  const align = (row: ReadonlyArray<string>) =>
    row.map((cell, index) => (index === 0 ? cell.padEnd(widths[index] ?? 0) : cell.padStart(widths[index] ?? 0))).join('  ')
  return [align(options.head), widths.map(width => '-'.repeat(width)).join('  '), ...options.rows.map(align)].join('\n')
}

/** One row per `@maocode` package the CLI imports, with one count per kind. */
const packageTable = (options: { readonly imports: ReadonlyArray<ClassifiedImport>; readonly markdown: boolean }): string => {
  const packages = new Map<string, Map<ImportKind, number>>()
  for (const entry of options.imports) {
    const counts = packages.get(entry.packageName) ?? new Map<ImportKind, number>()
    counts.set(entry.kind, (counts.get(entry.kind) ?? 0) + 1)
    packages.set(entry.packageName, counts)
  }
  const rows = [...packages]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, counts]) => [
      name,
      String([...counts.values()].reduce((total, count) => total + count, 0)),
      ...kinds.map(kind => String(counts.get(kind) ?? 0)),
    ])
  const totals = kinds.map(kind => String(options.imports.filter(entry => entry.kind === kind).length))
  return table({ head: ['package', 'imports', ...kinds], rows: [...rows, ['total', String(options.imports.length), ...totals]], markdown: options.markdown })
}

/** One row per package that ships modules in the bundle: how much of the release graph each owner accounts for. */
interface Owner {
  readonly name: string
  modules: number
  bytes: number
}

/** The owner of one bundled module: a plugin, a `packages/*` library, the CLI itself, or a dependency outside the repo. */
const ownerOf = (root: string, module: string): string => {
  const path = module.startsWith(root) ? module.slice(root.length + 1) : undefined
  if (path === undefined) return 'node_modules'
  const [directory, name] = path.split('/')
  if ((directory === 'plugins' || directory === 'packages' || directory === 'apps') && name !== undefined) return `${directory}/${name}`
  return path.startsWith('apps/') ? 'apps' : `${directory ?? 'root'}`
}

interface Graph {
  readonly entry: { readonly chunk: string; readonly modules: number; readonly bytes: number }
  readonly eager: { readonly chunks: number; readonly modules: number; readonly bytes: number }
  readonly release: { readonly chunks: number; readonly modules: number; readonly bytes: number }
  readonly owners: ReadonlyArray<Owner>
}

/** The bundle's own report: the entry chunk, what it imports statically, and every chunk the release ships. */
const graphOf = (root: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const output = yield* Effect.tryPromise({
      try: () =>
        build({
          input: path.join(root, 'apps/cli/src/main.ts'),
          platform: 'node',
          external: [...bundleExternals],
          logLevel: 'silent',
          output: { format: 'esm', minify: true, codeSplitting: true, entryFileNames: 'mao.mjs', chunkFileNames: 'chunks/[name]-[hash].mjs' },
        }),
      catch: error =>
        new InventoryFailed({
          message: `Building apps/cli/src/main.ts failed: ${error instanceof Error ? error.message : String(error)}`,
          hint: 'Fix the import or syntax error rolldown names in the message, then rerun node tooling/composition/inventory.ts.',
        }),
    })
    const chunks = output.output.flatMap(file => (file.type === 'chunk' ? [file] : []))
    const byName = new Map(chunks.map(chunk => [chunk.fileName, chunk]))
    const sizeOf = (chunk: (typeof chunks)[number]) => new TextEncoder().encode(chunk.code).length
    // The entry plus whatever it imports statically: the modules a bare `mao` evaluates before any command is loaded.
    const eager = new Map<string, (typeof chunks)[number]>()
    const pending = [chunks.find(chunk => chunk.isEntry)?.fileName ?? chunks[0]?.fileName ?? '']
    while (pending.length > 0) {
      const name = pending.pop()
      if (name === undefined || eager.has(name)) continue
      const chunk = byName.get(name)
      if (chunk === undefined) continue
      eager.set(name, chunk)
      pending.push(...chunk.imports)
    }
    const owners = new Map<string, Owner>()
    for (const chunk of chunks)
      for (const [module, info] of Object.entries(chunk.modules)) {
        const name = ownerOf(root, module)
        const owner = owners.get(name) ?? { name, modules: 0, bytes: 0 }
        owner.modules += 1
        owner.bytes += info.renderedLength ?? 0
        owners.set(name, owner)
      }
    const entryChunk = chunks.find(chunk => chunk.isEntry) ?? chunks[0]
    const eagerChunks = [...eager.values()]
    return {
      entry: {
        chunk: entryChunk?.fileName ?? '',
        modules: Object.keys(entryChunk?.modules ?? {}).length,
        bytes: entryChunk === undefined ? 0 : sizeOf(entryChunk),
      },
      eager: {
        chunks: eagerChunks.length,
        modules: eagerChunks.reduce((total, chunk) => total + Object.keys(chunk.modules).length, 0),
        bytes: eagerChunks.reduce((total, chunk) => total + sizeOf(chunk), 0),
      },
      release: {
        chunks: chunks.length,
        modules: [...owners.values()].reduce((total, owner) => total + owner.modules, 0),
        bytes: chunks.reduce((total, chunk) => total + sizeOf(chunk), 0),
      },
      owners: [...owners.values()].sort((left, right) => right.bytes - left.bytes),
    } satisfies Graph
  })

interface Arguments {
  readonly markdown: boolean
  readonly graph: boolean
}

const parse = (args: ReadonlyArray<string>): Arguments => ({
  markdown: args.includes('--markdown'),
  graph: !args.includes('--no-graph'),
})

/** The two source trees a distribution keeps thin: the client, and the core that assembles the built-ins. */
const scopes = [
  { directory: 'apps/cli/src', sources: CompositionWorkspace.sources },
  { directory: 'packages/runtime/src', sources: CompositionWorkspace.runtimeSources },
]

/** A package manifest as a dependency classification reads it: the two sections a direct dependency can sit in. */
const DirectDependencies = Schema.Struct({
  dependencies: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  devDependencies: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
})

/** The two packages whose direct dependencies a distribution has to shrink. */
const manifests = ['apps/cli', 'packages/runtime']

/** One row per direct dependency of a package, with the counts that decide its verdict. */
const dependencyTable = (options: { readonly classes: ReadonlyArray<DependencyClass>; readonly markdown: boolean }): string =>
  table({
    markdown: options.markdown,
    head: ['package', 'section', 'verdict', 'src value', 'src type-only', 'tests/scripts'],
    rows: options.classes.map(dependencyRow),
  })

const program = Effect.gen(function* () {
  const path = yield* Path.Path
  const fs = yield* FileSystem.FileSystem
  const root = path.resolve(import.meta.dirname, '../..')
  const argv = (yield* (yield* Stdio.Stdio).args).filter(argument => argument !== '')
  const options = parse(argv)
  const unknown = argv.filter(argument => argument !== '--markdown' && argument !== '--no-graph')
  if (unknown.length > 0) return yield* new UsageError({ message: `unknown argument ${unknown.join(' ')}`, hint: usage })

  const [context, allow] = yield* Effect.all([CompositionWorkspace.context(root), CompositionWorkspace.allowlist(root)])
  const heading = (title: string) => (options.markdown ? `### ${title}\n` : `\n${title}\n${'-'.repeat(title.length)}`)

  // Both directories a distribution has to keep thin, and for each the split that decides what a boot pays: a static
  // import is a module edge its importer always evaluates, a dynamic one is a row of a loader table.
  for (const scope of scopes) {
    const files = yield* scope.sources(root)
    const imports = files.flatMap(file => CompositionImports.classified({ file, context }))
    const runtime = imports.filter(entry => entry.kind === 'runtime')
    const staticEdges = runtime.filter(entry => !entry.dynamic)
    yield* Console.log(
      `${scope.directory} imports ${imports.length} specifiers of ${new Set(imports.map(entry => entry.packageName)).size} @maocode packages from ${files.length} files`,
    )
    yield* Console.log(heading(`By package (${scope.directory})`))
    yield* Console.log(packageTable({ imports, markdown: options.markdown }))
    yield* Console.log(heading(`Plugin runtime code (${scope.directory})`))
    yield* Console.log(
      `${runtime.length} imports of a plugin's runtime code: ${staticEdges.length} static module edges, ${runtime.length - staticEdges.length} dynamic loads.`,
    )
    yield* Effect.forEach(staticEdges, edge => Console.log(`  ${edge.from}:${edge.line} ${edge.specifier}`))
  }

  // What each manifest declares, judged by the imports its own package writes: a dependency nothing names is one the
  // declaration kept for a reason that no longer holds.
  for (const directory of manifests) {
    const manifest = yield* fs
      .readFileString(path.join(root, directory, 'package.json'))
      .pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(DirectDependencies))))
    const sources = yield* CompositionWorkspace.packageSources(root, directory)
    const classes = classifyDependencies({ manifest, src: sources.src, other: sources.other })
    yield* Console.log(heading(`Direct dependencies (${directory})`))
    yield* Console.log(
      `${classes.length} direct dependencies, from ${sources.src.length} src files and ${sources.other.length} tests and build scripts: ${dependencyVerdicts
        .map(verdict => `${classes.filter(entry => entry.verdict === verdict).length} ${verdict}`)
        .join(', ')}.`,
    )
    yield* Console.log(`\n${dependencyTable({ classes, markdown: options.markdown })}`)
  }

  const crossings = CompositionImports.cross({ files: yield* CompositionWorkspace.sources(root), context })
  const unreviewed = crossings.filter(crossing => !CompositionImports.allowed(crossing, allow.imports))
  yield* Console.log(heading('Reviewed runtime imports'))
  yield* Console.log(
    `apps/cli/src: ${crossings.length} imports of a plugin's runtime code from ${new Set(crossings.map(crossing => crossing.from)).size} files: ${crossings.length - unreviewed.length} reviewed in tooling/composition/allow.json, ${unreviewed.length} new.`,
  )
  if (unreviewed.length > 0) yield* Effect.forEach(unreviewed, crossing => Console.log(`  ${CompositionImports.describe(crossing)}`))
  if (!options.graph) return

  const graph = yield* graphOf(root)
  yield* Console.log(heading('Import graph (rolldown build of apps/cli/src/main.ts)'))
  yield* Console.log(
    table({
      markdown: options.markdown,
      head: ['scope', 'chunks', 'modules', 'bytes'],
      rows: [
        ['entry chunk', '1', String(graph.entry.modules), bytes(graph.entry.bytes)],
        ['entry + static imports', String(graph.eager.chunks), String(graph.eager.modules), bytes(graph.eager.bytes)],
        ['release', String(graph.release.chunks), String(graph.release.modules), bytes(graph.release.bytes)],
      ],
    }),
  )
  const plugins = graph.owners.filter(owner => owner.name.startsWith('plugins/'))
  const libraries = graph.owners.filter(owner => owner.name.startsWith('packages/'))
  // Module bytes as the bundler rendered them, before the minifier: the release row above is the chunks it wrote.
  yield* Console.log(heading('Where the release graph comes from'))
  yield* Console.log(
    table({
      markdown: options.markdown,
      head: ['owner', 'packages', 'modules', 'rendered bytes'],
      rows: [
        [
          'plugins/*',
          String(plugins.length),
          String(plugins.reduce((total, owner) => total + owner.modules, 0)),
          bytes(plugins.reduce((total, owner) => total + owner.bytes, 0)),
        ],
        [
          'packages/*',
          String(libraries.length),
          String(libraries.reduce((total, owner) => total + owner.modules, 0)),
          bytes(libraries.reduce((total, owner) => total + owner.bytes, 0)),
        ],
        ...graph.owners
          .filter(owner => !owner.name.startsWith('plugins/') && !owner.name.startsWith('packages/'))
          .map(owner => [owner.name, '1', String(owner.modules), bytes(owner.bytes)]),
      ],
    }),
  )

  // (a) of a distribution: the plugin packages a build ships. Compare the manifest's list with the bundle's, so the data
  // cannot claim a set the binary does not contain, nor leave out one it does.
  const distribution = yield* (yield* FileSystem.FileSystem)
    .readFileString(path.join(root, allow.manifest))
    .pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Struct({ packages: Schema.Array(Schema.String) })))))
  const directories = new Set(graph.owners.flatMap(owner => (owner.name.startsWith('plugins/') ? [owner.name] : [])))
  const shipped = new Set(context.plugins.filter(plugin => directories.has(plugin.directory)).map(plugin => plugin.name))
  const listed = new Set(distribution.packages)
  const unlisted = [...shipped].filter(name => !listed.has(name)).sort()
  const unshipped = [...listed].filter(name => !shipped.has(name)).sort()
  yield* Console.log(heading('Distribution packages'))
  yield* Console.log(
    `${allow.manifest} lists ${listed.size} plugin packages; this bundle contains ${shipped.size}${unlisted.length === 0 && unshipped.length === 0 ? ', the same set.' : '.'}`,
  )
  if (unlisted.length > 0) yield* Console.log(`  in the bundle, not listed: ${unlisted.join(', ')}`)
  if (unshipped.length > 0) yield* Console.log(`  listed, not in this bundle: ${unshipped.join(', ')}`)
})

if (import.meta.main) program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
