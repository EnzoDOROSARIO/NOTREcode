#!/usr/bin/env node
import { NodeRuntime, NodeServices } from '@effect/platform-node'
import { Console, Effect, FileSystem, Path, Schema, Stdio } from 'effect'
import { collectRegistry } from './collect.ts'
import { ReferencePages } from './reference.ts'
import { type Page, Site } from './site.ts'

const usage = `pnpm run docs:build   regenerate docs/reference/*.md from the registry and write the site to docs/dist/
pnpm run docs:check   fail when docs/reference/*.md differs from what the registry generates (CI)`

class DocsFailed extends Schema.TaggedError<DocsFailed>()('DocsFailed', { message: Schema.String, hint: Schema.String }) {}

/** Every page source: the root README, PRINCIPLES.md, AGENTS.md's golden rules, the guide, the reference, each README. */
const sourcePages = (options: { readonly repo: string; readonly reference: ReadonlyArray<readonly [string, string]> }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const read = (relative: string) => fs.readFileString(path.join(options.repo, relative))
    const readmes = (directory: string, section: Page['section'], prefix: string) =>
      Effect.gen(function* () {
        const names = (yield* fs.readDirectory(path.join(options.repo, directory))).sort()
        const pages = yield* Effect.forEach(names, name =>
          Effect.map(Effect.option(read(`${directory}/${name}/README.md`)), (text): ReadonlyArray<Page> =>
            text._tag === 'None' ? [] : [{ slug: `${prefix}-${name}`, title: name, section, source: `${directory}/${name}/README.md`, markdown: text.value }],
          ),
        )
        return pages.flat()
      })
    const guideDirectory = path.join(options.repo, 'docs', 'guide')
    const guideFiles = new Map<string, string>()
    const guideRaw = yield* read('docs/guide/plugin-author.md')
    for (const match of guideRaw.matchAll(/<!-- include: ([^\s]+) -->/gu)) {
      const file = match[1] ?? ''
      guideFiles.set(file, yield* fs.readFileString(path.join(guideDirectory, file)))
    }
    const start: ReadonlyArray<Page> = [
      { slug: 'index', title: 'Overview', section: 'Start', source: 'README.md', markdown: yield* read('README.md') },
      { slug: 'principles', title: 'Principles', section: 'Start', source: 'PRINCIPLES.md', markdown: yield* read('PRINCIPLES.md') },
      { slug: 'golden-rules', title: 'Golden rules', section: 'Start', source: 'AGENTS.md', markdown: Site.goldenRules(yield* read('AGENTS.md')) },
      {
        slug: 'plugin-author',
        title: 'Write a plugin',
        section: 'Guides',
        source: 'docs/guide/plugin-author.md',
        markdown: Site.expandIncludes(guideRaw, file => guideFiles.get(file)),
      },
      { slug: 'docs', title: 'About these docs', section: 'Guides', source: 'docs/README.md', markdown: yield* read('docs/README.md') },
      ...options.reference.map(([file, markdown]): Page => ({
        slug: `reference-${file.replace(/\.md$/u, '')}`,
        title: file === 'config.md' ? 'Configuration' : file === 'commands.md' ? 'Commands' : 'Operations',
        section: 'Reference',
        source: `docs/reference/${file}`,
        markdown,
      })),
    ]
    return [
      ...start,
      ...(yield* readmes('packages', 'Packages', 'pkg')),
      ...(yield* readmes('plugins', 'Plugins', 'plugin')),
      ...(yield* readmes('apps', 'Apps', 'app')),
    ]
  })

/** Build the site (and refresh the reference pages) or check that the committed pages are current. */
export const runDocs = (mode: string | undefined) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    if (mode !== 'build' && mode !== 'check') return yield* new DocsFailed({ message: `unknown mode ${mode ?? '(none)'}`, hint: usage })
    const repo = path.resolve(yield* path.fromFileUrl(new URL('../..', import.meta.url)))
    const registry = yield* collectRegistry(repo)
    const reference = ReferencePages.all(registry)
    const referenceDirectory = path.join(repo, 'docs', 'reference')
    const stale = yield* Effect.filter(reference, ([file, text]) =>
      Effect.map(fs.readFileString(path.join(referenceDirectory, file)).pipe(Effect.orElseSucceed(() => '')), current => current !== text),
    )
    const pages = yield* sourcePages({ repo, reference })
    const site = Site.render({ pages, extra: ReferencePages.schemaFiles(registry).map(([file, text]) => [`schemas/${file}`, text] as const) })
    const missing = yield* Effect.filter(site.repositoryLinks, link => Effect.map(fs.exists(path.join(repo, link.target)), exists => !exists))
    for (const link of missing) yield* Console.error(`warning: ${link.page}.html links to ${link.target}, which does not exist (fix the link in its source)`)

    if (mode === 'check') {
      if (stale.length > 0)
        return yield* new DocsFailed({
          message: `stale: ${stale.map(([file]) => `docs/reference/${file}`).join(', ')}`,
          hint: 'Run pnpm run docs:build and commit docs/reference/; the registry (operations, exposure, commands or settings) changed since.',
        })
      return yield* Console.log(`docs are current: ${reference.length} reference pages, ${pages.length} pages render`)
    }
    yield* fs.makeDirectory(referenceDirectory, { recursive: true })
    yield* Effect.forEach(stale, ([file, text]) => fs.writeFileString(path.join(referenceDirectory, file), text), { discard: true })
    const dist = path.join(repo, 'docs', 'dist')
    yield* fs.remove(dist, { recursive: true }).pipe(Effect.ignore)
    yield* Effect.forEach(
      site.files,
      ([file, text]) =>
        Effect.andThen(fs.makeDirectory(path.dirname(path.join(dist, file)), { recursive: true }), fs.writeFileString(path.join(dist, file), text)),
      { concurrency: 16, discard: true },
    )
    yield* Console.log(
      `wrote ${site.files.length} files to docs/dist (${pages.length} pages); docs/reference: ${stale.length === 0 ? 'unchanged' : `updated ${stale.map(([file]) => file).join(', ')}`}`,
    )
  }).pipe(Effect.catchTag('DocsFailed', error => Console.error(`${error.message}\n${error.hint}`).pipe(Effect.andThen(Effect.fail(error)))))

const program = Effect.gen(function* () {
  const [mode] = (yield* (yield* Stdio.Stdio).args).filter(arg => arg !== '--')
  return yield* runDocs(mode)
})

if (import.meta.main) program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
