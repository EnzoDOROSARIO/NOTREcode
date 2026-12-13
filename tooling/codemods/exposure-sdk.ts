#!/usr/bin/env node
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, FileSystem, Path, Schema, Stdio, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

const usage = `node tooling/codemods/exposure-sdk.ts [--write]

Moves every import of the exposure SDK (\`Exposure\`, \`exposeTools\`, \`toolsList\`, \`ToolDescriptor\`, …) from
\`@notrecode/mcp\`, \`@notrecode/mcp/contracts\` or a relative path to \`plugins/mcp/src/contracts.ts\` to
\`@notrecode/runtime-contracts/exposure\`, in every tracked source, test, fixture string and Markdown file. Names the mcp
plugin still owns keep their statement. Then prints the manifests whose \`@notrecode/mcp\` dependency no file of theirs
uses any more, and those that now need \`@notrecode/runtime-contracts\`. Without --write it changes nothing.`

class CodemodFailed extends Schema.TaggedError<CodemodFailed>()('CodemodFailed', { message: Schema.String, hint: Schema.String }) {}

const target = '@notrecode/runtime-contracts/exposure'

const moved = new Set([
  'CompletionSource',
  'ToolAudience',
  'ToolExposure',
  'InternalExposure',
  'ResourceExposure',
  'ViewExposure',
  'Exposure',
  'toolsExposed',
  'ToolDescriptor',
  'ResourceDescriptor',
  'ToolsListInput',
  'toolsList',
  'exposeTools',
])

const statement =
  /(import|export) (type )?\{([^}]*)\} from (?:'(@notrecode\/mcp(?:\/contracts)?)'|'\$\{import\.meta\.resolve\('(@notrecode\/mcp(?:\/contracts)?)'\)\}'|'(\.[^']*\/(?:contracts|index)\.ts)')/gu

const scanned = /\.(?:[cm]?[jt]sx?|md|txt|tmpl)$/u

const skipped = new Set(['plugins/mcp/src/index.ts', 'tooling/codemods/exposure-sdk.ts', 'packages/runtime-contracts/src/exposure.ts'])

const render = (options: {
  readonly keyword: string
  readonly typeOnly: boolean
  readonly specifiers: ReadonlyArray<string>
  readonly from: string
  readonly indent: string
}) => {
  const head = `${options.keyword} ${options.typeOnly ? 'type ' : ''}`
  const oneLine = `${head}{ ${options.specifiers.join(', ')} } from ${options.from}`
  if (options.indent.length + oneLine.length <= 160) return oneLine

  return `${head}{\n${options.specifiers.map(each => `${options.indent}  ${each},`).join('\n')}\n${options.indent}} from ${options.from}`
}

const rewrite = (options: { readonly file: string; readonly text: string; readonly resolve: (specifier: string) => string }) => {
  let count = 0
  const text = options.text.replaceAll(
    statement,
    (
      match,
      keyword: string,
      typeOnly: string | undefined,
      list: string,
      bare: string | undefined,
      resolved: string | undefined,
      relative: string | undefined,
      offset: number,
    ) => {
      if (relative !== undefined && !['plugins/mcp/src/contracts.ts', 'plugins/mcp/src/index.ts'].includes(options.resolve(relative))) return match
      const specifiers = list
        .split(',')
        .map(each => each.trim())
        .filter(each => each !== '')
      const isMoved = (specifier: string) => moved.has(specifier.replace(/^type\s+/u, '').split(/\s+as\s+/u)[0] ?? '')
      const going = specifiers.filter(isMoved)
      if (going.length === 0) return match
      const staying = specifiers.filter(each => !isMoved(each))
      const lineStart = options.text.lastIndexOf('\n', offset) + 1
      const prefix = options.text.slice(lineStart, offset)
      const indent = /^\s*$/u.test(prefix) ? prefix : ''
      const original = match.slice(match.indexOf(' from ') + ' from '.length)
      const from = resolved !== undefined ? `'\${import.meta.resolve('${target}')}'` : `'${target}'`
      const statements = [render({ keyword, typeOnly: typeOnly !== undefined, specifiers: going, from, indent })]
      if (staying.length > 0) statements.push(render({ keyword, typeOnly: typeOnly !== undefined, specifiers: staying, from: original, indent }))
      count += 1

      return statements.join(`\n${indent}`)
    },
  )

  return { file: options.file, text, count }
}

const Manifest = Schema.Struct({
  name: Schema.String,
  dependencies: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  devDependencies: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
})

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const args = yield* (yield* Stdio.Stdio).args
  if (args.includes('--help')) return yield* Console.log(usage)
  const write = args.includes('--write')
  const root = path.resolve(import.meta.dirname, '../..')
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const listed = yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(ChildProcess.make('jj', ['file', 'list', '--no-pager', '--color=never'], { cwd: root, stdin: 'ignore' }))
      const [code, output] = yield* Effect.all([handle.exitCode, handle.stdout.pipe(Stream.decodeText, Stream.mkString)], { concurrency: 'unbounded' })
      if (Number(code) !== 0) return yield* new CodemodFailed({ message: `jj file list exited ${code}`, hint: 'Run this from a notrecode jj workspace.' })

      return output
    }),
  )
  const all = listed.split('\n').filter(file => file !== '')
  const files = all.filter(file => scanned.test(file) && !skipped.has(file)).toSorted()
  const rewrites = yield* Effect.forEach(
    files,
    file =>
      Effect.map(fs.readFileString(path.join(root, file)), text =>
        rewrite({ file, text, resolve: specifier => path.relative(root, path.resolve(root, path.dirname(file), specifier)) }),
      ),
    { concurrency: 32 },
  )
  const changed = rewrites.filter(each => each.count > 0)
  for (const each of changed) yield* Console.log(`${each.file}: ${each.count} statement(s)`)
  if (write) yield* Effect.forEach(changed, each => fs.writeFileString(path.join(root, each.file), each.text), { concurrency: 32, discard: true })
  yield* Console.log(`${write ? 'rewrote' : 'would rewrite'} ${changed.length} file(s)${write ? '' : '; run again with --write to apply'}`)

  // A manifest keeps `@notrecode/mcp` while any file of its package still names it after the rewrite.
  const textOf = new Map(rewrites.map(each => [each.file, each.text]))
  const manifests = all.filter(file => file.endsWith('/package.json') && !file.includes('/fixtures/'))
  const directories = manifests.map(each => path.dirname(each)).toSorted((one, other) => other.length - one.length)
  const ownerOf = (file: string) => directories.find(directory => file.startsWith(`${directory}/`))
  for (const manifestFile of manifests.toSorted()) {
    const manifest = yield* fs.readFileString(path.join(root, manifestFile)).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(Manifest))))
    if (manifest.name === '@notrecode/mcp') continue
    const section =
      manifest.dependencies?.['@notrecode/mcp'] !== undefined
        ? 'dependencies'
        : manifest.devDependencies?.['@notrecode/mcp'] !== undefined
          ? 'devDependencies'
          : undefined
    const directory = path.dirname(manifestFile)
    const own = files.filter(file => ownerOf(file) === directory && !file.endsWith('.md'))
    const names = (needle: RegExp) => own.some(file => needle.test(textOf.get(file) ?? ''))
    const hasContracts =
      manifest.dependencies?.['@notrecode/runtime-contracts'] !== undefined || manifest.devDependencies?.['@notrecode/runtime-contracts'] !== undefined
    if (section !== undefined && !names(/@notrecode\/mcp['/]/u)) yield* Console.log(`DROP ${manifestFile} ${section} @notrecode/mcp`)
    const addTo = section ?? (manifest.dependencies === undefined ? 'devDependencies' : 'dependencies')
    if (!hasContracts && names(/@notrecode\/runtime-contracts\/exposure/u)) yield* Console.log(`ADD ${manifestFile} ${addTo} @notrecode/runtime-contracts`)
  }
})

NodeRuntime.runMain(program.pipe(Effect.provide(NodeServices.layer)))
