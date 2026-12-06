import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { PageAddress } from '../src/page-address.ts'

/**
 * Every copied page link names the server's public origin while one runs (owner, 2026-12-06: "everywhere relevant"), so
 * no view may build one from `location` itself: `PageAddress` is the one place that knows the public origin.
 */

/** A page path resolved against this page's own location (`new URL('/?thread=…', location.origin)`), or glued onto it. */
const builtFromLocation =
  /new URL\(\s*[`'"]\/[^)]*location\.(?:origin|href)|location\.origin\s*\+\s*[`'"]\/|\$\{[^}]*location\.origin[^}]*\}\/?\?(?:thread|view)=/u

describe('page addresses', () => {
  it('a copied link follows the public origin, keeping its path, query and fragment', () => {
    PageAddress.remember('https://box-a.tail0000.ts.net:8443/')
    assert.strictEqual(PageAddress.of('/?thread=t1'), 'https://box-a.tail0000.ts.net:8443/?thread=t1')
    assert.strictEqual(
      PageAddress.rebase('http://127.0.0.1:7340/?thread=t1#login=abc'),
      'https://box-a.tail0000.ts.net:8443/?thread=t1#login=abc',
      'an invitation made before the tunnel keeps its code',
    )
    PageAddress.remember(null)
    assert.strictEqual(PageAddress.rebase('http://127.0.0.1:7340/?thread=t1#login=abc'), 'http://127.0.0.1:7340/?thread=t1#login=abc')
  })

  it.effect('no view builds a page URL from location: they all go through PageAddress', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = path.resolve(yield* path.fromFileUrl(new URL('../../..', import.meta.url)))
      const plugins = yield* fs.readDirectory(path.join(root, 'plugins'))
      const sources = [
        path.join(root, 'apps/web/src'),
        path.join(root, 'packages/web-plugin/src'),
        ...plugins.map(plugin => path.join(root, 'plugins', plugin, 'src')),
      ]
      const offenders: Array<string> = []
      for (const dir of sources) {
        if (!(yield* fs.exists(dir))) continue
        const files = yield* fs.readDirectory(dir, { recursive: true })
        for (const file of files) {
          if (!file.endsWith('.ts') || file.endsWith('page-address.ts')) continue
          const text = yield* fs.readFileString(path.join(dir, file))
          if (!text.includes('location')) continue
          text.split('\n').forEach((line, index) => {
            if (builtFromLocation.test(line)) offenders.push(`${path.relative(root, path.join(dir, file))}:${String(index + 1)}: ${line.trim()}`)
          })
        }
      }
      assert.deepStrictEqual(offenders, [], 'build the URL with PageAddress.of / PageAddress.rebase instead')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
