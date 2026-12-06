import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { productionBuild } from './production-build.ts'

/** The first eight characters of the text's SHA-256, in base64url: what the stylesheet's name must carry. */
const sha256Prefix = (text: string) =>
  Effect.promise(() => globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))).pipe(
    Effect.map(digest =>
      btoa(String.fromCodePoint(...new Uint8Array(digest).subarray(0, 6)))
        .replaceAll('+', '-')
        .replaceAll('/', '_'),
    ),
  )

describe('web build: the atomic stylesheet', () => {
  it.effect(
    'is named after its final content, so a browser that cached an older build fetches the new rules',
    () =>
      Effect.gen(function* () {
        const files = yield* productionBuild
        const sheets = files.filter(file => file.kind === 'asset' && file.fileName.endsWith('.css'))
        assert.strictEqual(sheets.length, 1, 'one atomic stylesheet')
        const sheet = sheets[0]
        if (sheet === undefined) return
        // The rules YumCSS writes in after Vite named the file: the masks the row's Done and ⋯ draw are among them.
        assert.include(sheet.text, 'mask-image:url(', 'the icon masks are in the shipped stylesheet')
        assert.strictEqual(
          sheet.fileName.match(/-([\w-]{8})\.css$/u)?.[1],
          yield* sha256Prefix(sheet.text),
          'served immutable and cached first by the service worker, a name that does not follow the rules keeps them stale',
        )
        const page = files.find(file => file.fileName === 'index.html')
        assert.include(page?.text ?? '', `/${sheet.fileName}`, 'the page links the renamed stylesheet')
      }),
    // Justified: one production web build (measured 5 s alone on this machine).
    120_000,
  )
})
