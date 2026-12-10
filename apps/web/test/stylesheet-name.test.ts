import { assert, describe, it } from '@effect/vitest'
import { semanticColors } from '@maocode/design/preset'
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

  // A colour property the preset does not map ships its token name as a bare word: `border-inline-color:border` is
  // invalid CSS, so the edge falls back to the text's ink. The built sheet is what the page paints, so it is the proof.
  it.effect(
    'writes every colour token as its variable, logical sides and shorthands included',
    () =>
      Effect.gen(function* () {
        const files = yield* productionBuild
        const sheet = files.find(file => file.fileName.endsWith('.css'))?.text ?? ''
        const tokenNames = new Set(Object.keys(semanticColors.light))
        const bareTokens = [...sheet.matchAll(/(?<=[{;])([a-z-]*color|fill|stroke):([\w-]+)(?=[;}])/gu)]
          .map(match => match[0])
          .filter(declaration => tokenNames.has(declaration.slice(declaration.indexOf(':') + 1)))
        assert.deepStrictEqual([...new Set(bareTokens)], [], 'a colour property the preset does not map: add it to packages/design/src/preset.ts')
        assert.include(sheet, 'border-inline-start-color:var(--mao-color-border)')
        assert.include(sheet, 'border-inline-color:var(--mao-color-border)')
      }),
    // Justified: it waits on the same shared production web build.
    120_000,
  )
})
