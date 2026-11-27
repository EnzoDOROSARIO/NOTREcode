import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { createServer } from 'vite'
import { buildWeb } from '../src/build.ts'
import { buttonClasses } from '../src/web/ui/button-classes.ts'
import { cssExtractor, webViteConfig } from '../src/vite-config.ts'

/** Raw color literals: views name semantic tokens (`fg`, `bg-raised`, `accent`…) and only the preset holds values. */
const rawColor = /#[0-9a-f]{3,8}\b|\b(?:rgb|rgba|hsl|hsla|oklch|oklab|lab|lch|color)\(/i

/** The sheet without its `@media (hover: hover) { … }` blocks (balanced braces, nested media included). */
const outsideHoverMedia = (sheet: string): string => {
  const marker = '@media (hover: hover)'
  let rest = sheet
  let kept = ''
  for (let start = rest.indexOf(marker); start !== -1; start = rest.indexOf(marker)) {
    kept += rest.slice(0, start)
    let depth = 0
    let index = rest.indexOf('{', start)
    for (; index < rest.length; index += 1) {
      if (rest[index] === '{') depth += 1
      if (rest[index] === '}') depth -= 1
      if (depth === 0) break
    }
    rest = rest.slice(index + 1)
  }
  return kept + rest
}

describe('web styles', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect(
      'the build emits one atomic stylesheet and folds every css() call',
      () =>
        Effect.gen(function* () {
          const files = yield* buildWeb({ write: false })
          const stylesheets = files.filter(file => file.fileName.endsWith('.css'))
          assert.strictEqual(stylesheets.length, 1, `one stylesheet, got ${stylesheets.map(file => file.fileName).join(', ')}`)
          const sheet = stylesheets[0]?.text ?? ''
          // Atomic: one declaration per class rule, the preset's semantic tokens as variables, light and dark.
          assert.match(sheet, /\.[\w\\ ]+\{display:flex\}/)
          // An island cannot draw the shell's inline SVG (`@effect/ui/html` has no SVG tags): its icon is a CSS mask, and
          // the glyph ships in the same stylesheet as every other atom.
          assert.match(sheet, /mask-image:url\("data:image\/svg\+xml,/)
          // Dark follows the OS until the page picks a scheme (`data-scheme`), then the attribute decides (themes too).
          assert.match(sheet, /@media \(prefers-color-scheme: dark\)\{:root:not\(\[data-scheme\]\) \{--/)
          assert.match(sheet, /:root\[data-scheme="dark"\] \{--/)
          assert.match(sheet, /:root\[data-theme="warm"\]\[data-scheme="dark"\] \{--/)
          assert.match(sheet, /@media \(max-width: 767px\)/)
          assert.notMatch(sheet, /\.(?:thread-row|tool-head|composer|sidebar)\b/, 'no hand-written component classes')
          // Hover tints only where a pointer hovers (plans/17 WB6): a tap fires `:hover` on a phone and the tint stuck.
          assert.include(sheet, '@media (hover: hover)')
          assert.deepStrictEqual(outsideHoverMedia(sheet).match(/[^{}]*:hover[^{}]*\{/gu) ?? [], [], 'a :hover rule outside @media (hover: hover)')
          // Every call was replaced by its class string at build time: the css() runtime and the preset never ship.
          const script = files
            .filter(file => file.kind === 'chunk')
            .map(file => file.text)
            .join('\n')
          assert.notInclude(script, 'requires an explicit CSS unit')
          assert.notInclude(script, 'gray-25')
        }),
      // A real Vite production build of the whole UI; ~2 s on an M-series laptop, so the 2 s default is too tight.
      30_000,
    )

    // The plugin styling contract: plugins read these instead of hashed custom properties (README, "Styling a plugin view").
    it.effect(
      'publishes the documented --mao-* token variables',
      () =>
        Effect.gen(function* () {
          const files = yield* buildWeb({ write: false })
          const sheet = files.find(file => file.fileName.endsWith('.css'))?.text ?? ''
          const documented = [
            '--mao-color-bg',
            '--mao-color-bg-raised',
            '--mao-color-fg',
            '--mao-color-fg-muted',
            '--mao-color-border',
            '--mao-color-accent',
            '--mao-color-success',
            '--mao-color-danger',
            '--mao-space-0-5',
            '--mao-space-2',
            '--mao-space-neg-1',
            '--mao-radius-md',
            '--mao-font-sans',
            '--mao-text-base',
            '--mao-weight-semibold',
            '--mao-leading-base',
            '--mao-elevation-raised',
            '--mao-color-accent-subtle',
            '--mao-duration-fast',
            '--mao-ease-out',
            '--mao-tracking-normal',
          ]
          for (const name of documented) assert.include(sheet, `${name}:`, `${name} is documented in apps/web/README.md`)
          // Every custom property the sheet declares is part of the contract: a hashed name would leak past the docs.
          const declared = [...sheet.matchAll(/(?:^|[{;\s])(--[^:;\s{}]+)\s*:/gu)].map(match => match[1])
          assert.isAbove(declared.length, 50)
          assert.deepStrictEqual(
            declared.filter(name => !name?.startsWith('--mao-')),
            [],
            'a token without an authored --mao-* name',
          )
          // Light is the base, dark follows the OS, as documented for plugins.
          const dark = sheet.slice(sheet.indexOf('@media (prefers-color-scheme: dark)'))
          assert.include(dark, '--mao-color-fg:')
        }),
      30_000,
    )

    it.effect('views use tokens, never raw colors', () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const source = path.resolve(import.meta.dirname, '../src/web')
        const preset = path.join(source, 'design', 'preset.ts')
        const files = (yield* fs.readDirectory(source, { recursive: true }))
          .map(file => path.join(source, file))
          .filter(file => file.endsWith('.ts') && file !== preset)
        assert.isAbove(files.length, 5)
        const offenders: Array<string> = []
        for (const file of files) {
          const lines = (yield* fs.readFileString(file)).split('\n')
          lines.forEach((line, index) => {
            if (rawColor.test(line)) offenders.push(`${path.relative(source, file)}:${index + 1}: ${line.trim()}`)
          })
        }
        assert.deepStrictEqual(offenders, [], 'move the color into src/web/design/preset.ts and use its semantic token')
      }),
    )

    // The button classes are shared: a Foldkit view passes one to `attributes: { button: [h.Class(…)] }` and an Effect
    // UI component uses one as its `class`, so both draw the same button. The extractor folds a `css.class` call into the
    // one atomic stylesheet at build time, and its scan of the sources is what proves these classes fold at all: nothing
    // imports them yet (each view's own migration chunk swaps its recipe for one), so no view would render broken to
    // show a call the extractor left unfolded — and a class it leaves unfolded ships no rule.
    it(
      'folds every shared button class into the atomic stylesheet',
      () => {
        const sheet = cssExtractor().load('\0yumcss:css.css') ?? ''
        /** A class name that starts with a digit is written as its hex escape (`3obni5` → `\33 obni5`). */
        const selector = (name: string) => name.replace(/^\d/u, digit => `\\${digit.codePointAt(0)!.toString(16)} `)
        const unfolded = Object.entries(buttonClasses).flatMap(([name, classes]) =>
          classes
            .split(' ')
            .filter(className => !sheet.includes(`.${selector(className)}`))
            .map(className => `${name}: ${className}`),
        )
        assert.deepStrictEqual(unfolded, [], 'a class the extractor did not fold ships no CSS: keep the css.class call literal')
        // What a view cannot get anywhere else: the inverse fill on tokens, its hover blend, and the phone floor.
        assert.include(sheet, 'background-color:var(--mao-color-fg)')
        assert.include(sheet, 'color-mix(in oklab, var(--mao-color-fg) 85%')
        assert.match(sheet, /@media \(max-width: 767px\)\{[^@]*min-height:44px/u)
      },
      // The scan of every view source, once: ~1 s on an M-series laptop.
      10_000,
    )

    // Guards patches/yumcss@0.0.0.patch (upstream-issues rows 2 and 3), with the shell's extractor (scan rooted at the
    // repository): unpatched, a screenshot or SQLite write pushed a stylesheet update into the page, and any change made
    // HMR reload the preset by a URL relative to the scan root (`/apps/web/src/web/design/css.ts`) that Vite, rooted at
    // apps/web, could not load, so the page showed the error overlay.
    it.effect(
      'only a change to a scanned source pushes a stylesheet update, and any change reloads the preset without failing',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const root = path.resolve(import.meta.dirname, '..')
          const extractor = cssExtractor()
          const server = yield* Effect.acquireRelease(
            Effect.promise(() => createServer({ ...webViteConfig({ root }), plugins: [extractor], server: { middlewareMode: true, hmr: false, watch: null } })),
            server => Effect.promise(() => server.close()),
          )
          yield* Effect.promise(() => server.transformRequest('yumcss:css'))
          // A view importing `css` registers the preset as a composition, which HMR reloads on a change.
          yield* Effect.promise(() => server.transformRequest('/src/web/views/goal-chip.ts'))
          const pushed = (file: string) =>
            Effect.tryPromise(() => extractor.handleHotUpdate({ file: path.join(root, file), modules: [], server })).pipe(
              Effect.map(modules => (modules ?? []).map(module => module.id)),
              Effect.catch(error => Effect.succeed([`failed: ${String(error)}`])),
            )
          assert.deepStrictEqual(yield* pushed('artifacts/desktop-01-empty.png'), [])
          assert.deepStrictEqual(yield* pushed('.runtime/home/maocode.db'), [])
          assert.deepStrictEqual(yield* pushed('src/web/main.ts'), ['\0yumcss:css.css'])
        }).pipe(Effect.scoped),
      // Boots a Vite dev server and scans the UI sources once.
      10_000,
    )
  })
})
