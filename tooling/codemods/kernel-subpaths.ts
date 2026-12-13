#!/usr/bin/env node
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Array, Console, Effect, FileSystem, Path, Schema, Stdio, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { parseSync } from 'oxc-parser'

const usage = `node tooling/codemods/kernel-subpaths.ts [--write]

Rewrites every import or re-export of the \`@notrecode/kernel\` root to the kernel subpath each name lives in
(\`@notrecode/kernel/operation\`, \`/contribution\`, …), one statement per subpath, in every tracked file: source, tests,
plugin sources written as strings, Markdown and fixtures. Without --write it changes nothing and prints each file it would
rewrite. A name no kernel module declares is an error that names the file.`

class CodemodFailed extends Schema.TaggedError<CodemodFailed>()('CodemodFailed', { message: Schema.String, hint: Schema.String }) {}

/**
 * `import { a, type B } from '@notrecode/kernel'`, `export type { C } from …`, and the spelling a test writes into a plugin
 * file it generates, `from '${import.meta.resolve('@notrecode/kernel')}'`. The quote before `import` tells a statement
 * inside a one-line string, whose split statements must stay separate strings. A relative `…/index.ts` is captured and
 * rewritten only when it resolves to the deleted `packages/kernel/src/index.ts`.
 */
const statement =
  /(["'`]?)(import|export) (type )?\{([^}]*)\} from (?:'@notrecode\/kernel'|"@notrecode\/kernel"|'\$\{import\.meta\.resolve\('@notrecode\/kernel'\)\}'|'(\.[^']*\/index\.ts)')/gu

const scanned = /\.(?:[cm]?[jt]sx?|md|txt|json|tmpl)$/u

/** Each name a kernel module declares itself (not one it forwards), from the `exports` subpaths of the kernel package. */
const kernelNames = Effect.fn('kernel names')(function* (root: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const manifest = yield* fs
    .readFileString(path.join(root, 'packages/kernel/package.json'))
    .pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Struct({ exports: Schema.Record(Schema.String, Schema.String) })))))
  const owners = new Map<string, Array<string>>()
  for (const [subpath, target] of Object.entries(manifest.exports)) {
    if (subpath === '.' || !target.endsWith('.ts')) continue
    const file = path.join(root, 'packages/kernel', target)
    const parsed = parseSync(file, yield* fs.readFileString(file))
    for (const entry of parsed.module.staticExports.flatMap(each => each.entries)) {
      if (entry.moduleRequest !== null || entry.exportName.name === null) continue
      owners.set(entry.exportName.name, [...new Set([...(owners.get(entry.exportName.name) ?? []), `@notrecode/kernel${subpath.slice(1)}`])])
    }
  }
  const ambiguous = [...owners].filter(([, subpaths]) => subpaths.length > 1)
  if (Array.isReadonlyArrayNonEmpty(ambiguous))
    return yield* new CodemodFailed({
      message: `kernel names declared in two modules: ${ambiguous.map(([name, subpaths]) => `${name} (${subpaths.join(', ')})`).join('; ')}`,
      hint: 'Rename one of them so each kernel name has one home.',
    })

  return new Map([...owners].map(([name, subpaths]) => [name, subpaths[0] ?? ''] as const))
})

/** One statement split by subpath, `type` kept per name, the whole-statement `type` kept per statement. */
const split = (options: {
  readonly names: ReadonlyMap<string, string>
  readonly file: string
  readonly quote: string
  readonly keyword: string
  readonly typeOnly: boolean
  readonly list: string
  readonly resolved: boolean
  /** A relative import of the deleted `packages/kernel/src/index.ts`: each module is imported by its file, relative too. */
  readonly relative: ((subpath: string) => string) | undefined
  readonly indent: string
}) => {
  const specifiers = options.list
    .split(',')
    .map(each => each.trim())
    .filter(each => each !== '')
  const bySubpath = new Map<string, Array<string>>()
  const unknown: Array<string> = []
  for (const specifier of specifiers) {
    const imported = specifier.replace(/^type\s+/u, '').split(/\s+as\s+/u)[0] ?? ''
    const subpath = options.names.get(imported)
    if (subpath === undefined) unknown.push(imported)
    else bySubpath.set(subpath, [...(bySubpath.get(subpath) ?? []), specifier])
  }
  const from = (subpath: string) => {
    if (options.relative !== undefined) return `'${options.relative(subpath)}'`
    return options.resolved ? `'\${import.meta.resolve('${subpath}')}'` : `'${subpath}'`
  }
  const statements = [...bySubpath]
    .toSorted(([one], [other]) => one.localeCompare(other))
    .map(([subpath, list]) => `${options.keyword} ${options.typeOnly ? 'type ' : ''}{ ${list.join(', ')} } from ${from(subpath)}`)
  // Inside a one-line string the statements become strings of their own, in the list that string sits in.
  const joiner = options.quote === '"' || options.quote === "'" ? `${options.quote},\n${options.indent}${options.quote}` : `\n${options.indent}`

  return { text: `${options.quote}${statements.join(joiner)}`, unknown }
}

const rewrite = (options: {
  readonly names: ReadonlyMap<string, string>
  readonly file: string
  readonly text: string
  readonly resolve: (specifier: string) => string
  readonly relativeTo: (target: string) => string
}) => {
  const unknown: Array<string> = []
  let count = 0
  const text = options.text.replaceAll(
    statement,
    (match, quote: string, keyword: string, typeOnly: string | undefined, list: string, specifier: string | undefined, offset: number) => {
      if (specifier !== undefined && options.resolve(specifier) !== 'packages/kernel/src/index.ts') return match
      const relative =
        specifier === undefined ? undefined : (subpath: string) => options.relativeTo(`packages/kernel/src/${subpath.slice('@notrecode/kernel/'.length)}.ts`)
      const lineStart = options.text.lastIndexOf('\n', offset) + 1
      // A statement that starts its line keeps that indentation; one that opens a template mid-line (`'a.ts': \`import …`) is
      // template text, whose next lines start at column 0.
      const prefix = options.text.slice(lineStart, offset)
      const indent = /^\s*$/u.test(prefix) ? prefix : ''
      const result = split({
        names: options.names,
        file: options.file,
        quote,
        keyword,
        typeOnly: typeOnly !== undefined,
        list,
        resolved: match.includes('import.meta.resolve'),
        relative,
        indent,
      })
      // A fixture string naming no kernel export (`import { shared } from '@notrecode/kernel'`) only spells a bare package.
      if (result.unknown.length === list.split(',').filter(each => each.trim() !== '').length) return match
      unknown.push(...result.unknown)
      count += 1
      return result.text
    },
  )

  return { file: options.file, text, count, unknown }
}

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const args = yield* (yield* Stdio.Stdio).args
  if (args.includes('--help')) return yield* Console.log(usage)
  const write = args.includes('--write')
  const root = path.resolve(import.meta.dirname, '../..')
  const names = yield* kernelNames(root)
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  // The tracked files, as jj lists them: an ignored copy or a node_modules tree is never rewritten.
  const listed = yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(ChildProcess.make('jj', ['file', 'list', '--no-pager', '--color=never'], { cwd: root, stdin: 'ignore' }))
      const [code, output] = yield* Effect.all([handle.exitCode, handle.stdout.pipe(Stream.decodeText, Stream.mkString)], { concurrency: 'unbounded' })
      if (Number(code) !== 0) return yield* new CodemodFailed({ message: `jj file list exited ${code}`, hint: 'Run this from a notrecode jj workspace.' })

      return output
    }),
  )
  const files = listed
    .split('\n')
    .filter(file => scanned.test(file) && !file.startsWith('packages/kernel/src/') && file !== 'tooling/codemods/kernel-subpaths.ts')
    .toSorted()
  const rewrites = yield* Effect.forEach(
    files,
    file =>
      Effect.map(fs.readFileString(path.join(root, file)), text =>
        rewrite({
          names,
          file,
          text,
          resolve: specifier => path.relative(root, path.resolve(root, path.dirname(file), specifier)),
          relativeTo: target => {
            const relative = path.relative(path.dirname(file), target)
            return relative.startsWith('.') ? relative : `./${relative}`
          },
        }),
      ),
    { concurrency: 32 },
  )
  const changed = rewrites.filter(each => each.count > 0)
  const unknown = changed.filter(each => Array.isReadonlyArrayNonEmpty(each.unknown))
  if (Array.isReadonlyArrayNonEmpty(unknown))
    return yield* new CodemodFailed({
      message: unknown.map(each => `${each.file}: ${each.unknown.join(', ')}`).join('\n'),
      hint: 'These names come from the kernel root but no kernel module declares them: export them from their module first.',
    })
  for (const each of changed) yield* Console.log(`${each.file}: ${each.count} statement(s)`)
  if (write) yield* Effect.forEach(changed, each => fs.writeFileString(path.join(root, each.file), each.text), { concurrency: 32, discard: true })

  return yield* Console.log(`${write ? 'rewrote' : 'would rewrite'} ${changed.length} file(s)${write ? '' : '; run again with --write to apply'}`)
})

NodeRuntime.runMain(program.pipe(Effect.provide(NodeServices.layer)))
