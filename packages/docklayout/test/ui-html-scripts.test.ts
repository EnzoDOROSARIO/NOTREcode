import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'

/**
 * A plugin's `ui/` folder is served from its own route, so every `<script>` in its HTML is a sibling `.js` file the route
 * also serves. An inline `<script>` would need a hash or nonce in that route's policy; none is issued, so it would be
 * refused exactly as the page CSP refused the old `srcdoc` frames. The repository ships none, and this test keeps it that
 * way: no inline script, and every `src` names a file the plugin folder holds.
 */
const roots = ['plugins', 'packages'] as const

const inlineScript = /<script\b([^>]*)>/giu

const srcOf = (attributes: string): string | undefined =>
  /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/iu
    .exec(attributes)
    ?.slice(1)
    .find(value => value !== undefined)

const workspace = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = path.resolve(yield* path.fromFileUrl(new URL('../../..', import.meta.url)))
  const files: Array<string> = []
  for (const directory of roots) {
    const found = yield* fs.glob('**/ui/**/*.html', { root: path.join(root, directory), exclude: ['**/node_modules', '**/dist'] })
    files.push(...found.map(file => path.join(directory, file)))
  }

  return { fs, path, root, files }
})

describe('plugin ui/ HTML', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect('ships no inline <script>, and every script src is a file the plugin folder holds', () =>
      Effect.gen(function* () {
        const { fs, path, root, files } = yield* workspace
        assert.isAbove(files.length, 0, 'the scan reached the plugin ui/ folders')
        const found = yield* Effect.forEach(files, file =>
          Effect.gen(function* () {
            const html = yield* fs.readFileString(path.join(root, file))
            const tags = Array.from(html.matchAll(inlineScript))
            const inline = tags.filter(match => srcOf(match[1] ?? '') === undefined).map(() => file)
            const scripts = yield* Effect.forEach(
              tags.flatMap(match => {
                const src = srcOf(match[1] ?? '')
                return src === undefined ? [] : [src]
              }),
              src =>
                fs
                  .exists(path.join(root, path.dirname(file), src))
                  .pipe(Effect.map(exists => (exists ? [] : [`${file}: <script src="${src}"> is not a file beside it`]))),
            )

            return [...inline.map(entry => `${entry}: inline <script> (move it to a served .js file)`), ...scripts.flat()]
          }),
        )
        assert.deepStrictEqual(found.flat(), [])
      }),
    )
  })
})
