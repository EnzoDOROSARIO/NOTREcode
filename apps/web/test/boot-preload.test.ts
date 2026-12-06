import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import type { BuiltChunk } from '../src/build.ts'
import { productionBuild } from './production-build.ts'

/**
 * A cold load used to find the thread view's lazy chunks one `import()` wave at a time: the entry, then the session check,
 * then the shell's parts, then the composer, each wave a round trip after the last (eight to ten waves before the
 * composer, 150 ms each on a phone over 4G: `bench/tti/README.md`). The page now names them in `index.html` as
 * `modulepreload`, so the browser fetches them beside the entry; they still run only when the shell draws them.
 */

const preloaded = (html: string) => new Set([...html.matchAll(/<link rel="modulepreload"[^>]*href="\/([^"]+)"/gu)].map(match => match[1]))

const chunkOf = (chunks: ReadonlyArray<BuiltChunk>, module: string) => chunks.find(chunk => chunk.modules.some(entry => entry.id.endsWith(module)))

describe('web boot preload', () => {
  it.effect(
    'index.html preloads the lazy chunks a load runs before the composer takes input, and they stay lazy',
    () =>
      Effect.gen(function* () {
        const files = yield* productionBuild
        const chunks = files.filter(file => file.kind === 'chunk')
        const page = files.find(file => file.fileName === 'index.html')
        assert.isDefined(page)
        const links = preloaded(page?.text ?? '')
        // What runs with the page: the entry and everything it imports statically. A preload must not add to it.
        const initial = new Set<string>()
        const load = (fileName: string) => {
          if (initial.has(fileName)) return
          initial.add(fileName)
          for (const imported of chunks.find(chunk => chunk.fileName === fileName)?.imports ?? []) load(imported)
        }
        for (const entry of chunks.filter(chunk => chunk.isEntry)) load(entry.fileName)
        for (const module of ['/web/views/composer-component.ts', '/web/shell-actions.ts', '/web/login/session.ts', '/web/shell/tips-host.ts']) {
          const chunk = chunkOf(chunks, module)
          assert.isDefined(chunk, `${module} is in a chunk`)
          assert.isFalse(initial.has(chunk?.fileName ?? ''), `${module} still loads lazily, not with the page`)
          assert.isTrue(links.has(chunk?.fileName), `index.html preloads ${chunk?.fileName} (${module})`)
          for (const imported of chunk?.imports ?? [])
            assert.isTrue(links.has(imported) || initial.has(imported), `index.html preloads ${imported}, which ${module} imports`)
        }
        // What draws after the composer stays off the list, and so does a view nobody opens on load (the whiteboard's
        // editor is megabytes): a cold phone would download them before the composer.
        const later = chunks.filter(chunk =>
          chunk.modules.some(entry => entry.id.endsWith('/web/views/timeline-component.ts') || entry.id.includes('/@excalidraw/')),
        )
        assert.isNotEmpty(later)
        for (const chunk of later) assert.isFalse(links.has(chunk.fileName), `${chunk.fileName} is not preloaded`)
      }),
    // A real Vite production build of the whole UI; ~3 s on an M-series laptop, so the 2 s default is too tight.
    30_000,
  )
})
