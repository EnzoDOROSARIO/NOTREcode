import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { createServer } from 'vite'
import { productionBuild } from './production-build.ts'
import { buttonClasses } from '../src/web/ui/button-classes.ts'
import { cssExtractor, webViteConfig } from '../src/vite-config.ts'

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

/**
 * The two pane rules a ported recipe keeps (the web design port, WW3). A pane is drawn inside a dock panel that can be
 * 360 px wide on a 1280 px screen, so its own layout cannot be keyed off the viewport: it sizes to its box (a container
 * query, `containerType` + `@container`) and the shell keeps the viewport. And motion spends a duration token
 * (`--mao-duration-fast`), never a number: only `transitionDuration`/`animationDuration` are token-typed, so the
 * `animation` and `transition` shorthands are the ways a literal slips in.
 */
interface PaneStyleDebt {
  /** A duration written as a number instead of a duration token. */
  readonly duration: number
  /** A viewport-driven layout inside a pane recipe: a `phone`/`wide` condition or a width `@media` rule. */
  readonly viewport: number
}

/** A module that draws the shell itself: it owns the viewport, so it is never a pane recipe. */
const shellModule = /^src\/web\/(?:entry|install|layout-url|theme|shell\/(?!thread\/)[^/]+)\.ts$/u

const viewportConditions: ReadonlyArray<string> = ['phone', 'wide']

/** What a viewport condition may still set in a pane: the 44 px touch seat, which follows the finger, not the window. */
const touchSeats = new Set(['minBlockSize', 'minHeight', 'minInlineSize', 'minWidth'])

const durationDeclarations = new Set(['animation', 'animationDelay', 'animationDuration', 'transition', 'transitionDelay', 'transitionDuration'])

/** A duration written by hand: `120ms`, `.4s`, and never `fast` or `base`. */
const literalDuration = /(?:^|[^\w-])\d+(?:\.\d+)?m?s\b/u

const declaration = /(?:^|[{,\s])([A-Za-z_$][\w$]*)\s*:\s*([^,{}\n]+)/gu

/** A width or height media rule in a pane's own recipe: the viewport standing in for the pane's box. */
const viewportMedia = /@media[^'"`\n]*\((?:max|min)-(?:width|height)\s*:/gu

/** The body of every `name: { … }` condition in the text, by balanced braces (a nested rule is part of it). */
const conditionsOf = (text: string, name: string): ReadonlyArray<string> => {
  const bodies: Array<string> = []
  for (const match of text.matchAll(new RegExp(`\\b${name}:\\s*\\{`, 'gu'))) {
    const start = text.indexOf('{', match.index)
    let depth = 0
    let index = start
    for (; index < text.length; index += 1) {
      if (text[index] === '{') depth += 1
      if (text[index] === '}') depth -= 1
      if (depth === 0) break
    }
    bodies.push(text.slice(start + 1, index))
  }
  return bodies
}

const paneStyleDebt = (text: string): PaneStyleDebt => {
  let duration = 0
  for (const match of text.matchAll(declaration)) {
    if (!durationDeclarations.has(match[1] ?? '')) continue
    if (literalDuration.test(match[2] ?? '')) duration += 1
  }
  let viewport = 0
  for (const name of viewportConditions) {
    for (const body of conditionsOf(text, name)) {
      const keys = [...body.matchAll(declaration)].map(match => match[1] ?? '')
      if (keys.length > 0 && keys.every(key => touchSeats.has(key))) continue
      viewport += 1
    }
  }
  return { duration, viewport: viewport + [...text.matchAll(viewportMedia)].length }
}

/**
 * The debt of the pane recipes in `files`, one row per listed recipe whether the file exists yet or not: a recipe this
 * batch creates is counted as clean from the day it lands, so its first finding fails without editing this guard.
 */
const paneStyleDebtOf = (files: ReadonlyArray<{ readonly path: string; readonly text: string }>, recipes: ReadonlyArray<string>) =>
  Object.fromEntries(
    recipes.map(recipe => {
      const file = files.find(candidate => candidate.path === recipe)
      return [recipe, file === undefined ? { duration: 0, viewport: 0 } : paneStyleDebt(file.text)]
    }),
  )

/** One row of the ledger: the debt measured for one recipe, as the fixture and the tree both spell it. */
const row = (duration: number, viewport: number): PaneStyleDebt => ({ duration, viewport })

/**
 * The pane recipes this batch ports: the inbox, the thread header, and the shared status grammar on the day it exists.
 * Counts only ever go down: fix the recipe and lower its row in the same change; a finding added on top fails.
 */
const paneRecipes: ReadonlyArray<string> = [
  '../../plugins/inbox/src/ui/notifications.ts',
  'src/web/shell/thread/thread-panel-part.ts',
  'src/web/views/status-marks.ts',
]

/** Measured on the tree this guard landed against, per recipe: only the ported recipes are scanned. */
const paneStyleBaseline = {
  // The one literal left in the batch: the header's run dot pulses on `animation: 'pulse 1.4s …'`, which is a shorthand
  // the token types cannot catch. The nine viewport layouts are the header's phone row and its wide end alignment, its
  // title on a wide screen and its width on a phone (the title is drawn on a phone only), the column paddings and the
  // composer row's phone gap; a dock pane at 360 px never sees them.
  'src/web/shell/thread/thread-panel-part.ts': row(1, 9),
  '../../plugins/inbox/src/ui/notifications.ts': row(0, 0),
  'src/web/views/status-marks.ts': row(0, 0),
}

describe('web styles', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect(
      'the build emits one atomic stylesheet and folds every css() call',
      () =>
        Effect.gen(function* () {
          const files = yield* productionBuild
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
          // A pseudo-element cannot be hovered: `_hover: { '&::after': … }` composes to `::after:is(:hover, [data-hover])`,
          // which never matches. A pseudo-element's own hover writes `&:hover::after` under the `hoverable` condition.
          assert.deepStrictEqual(sheet.match(/::(?:before|after)[^{}]*:is\(:hover/gu) ?? [], [], 'a hover written on a pseudo-element, which can never match')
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
          const files = yield* productionBuild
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

    // The button classes are shared: every Effect UI component uses one as its `class`, so all draw the same button. The
    // extractor folds a `css.class` call into the one atomic stylesheet at build time, and its scan of the sources is what proves these classes fold at all: nothing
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
      // CPU-bound, no timer to wait on: one single-threaded scan of every UI source. Linux x86-64, 2026-12-06: 8.1 s alone on
      // two idle cores (taskset -c 6,7), 8.7 s on one, 19.6 s on one core shared with a busy loop; macOS M-series at load
      // 40: 9.3-11.6 s. CI's 2-core VM runs two workers and timed out at 10 s.
      30_000,
    )

    // The pane rules, proven on fixtures first so a rule that stopped matching cannot pass as "no debt": a good recipe
    // (container query, duration token, 44 px touch seat) is clean, a bad one is counted, and the shell keeps the viewport.
    it('a pane recipe sizes to its own box and spends a duration token', () => {
      const goodPane = `const styles = {
        card: css.class({ display: 'flex', transitionDuration: 'fast', animationDuration: 'base' }),
        row: css.class({ display: 'grid', containerType: 'inline-size', '@container (min-width: 30rem)': { gridTemplateColumns: '1fr 1fr' } }),
        seat: css.class({ phone: { minHeight: '44px', minWidth: '44px' } }),
      }`
      const badPane = `const styles = {
        dot: css.class({ animation: 'pulse 1.4s ease-in-out infinite' }),
        header: css.class({ display: 'flex', phone: { flexWrap: 'wrap', minHeight: '52px' } }),
        title: css.class({ wide: { position: 'absolute' } }),
      }`
      assert.deepStrictEqual(paneStyleDebt(goodPane), { duration: 0, viewport: 0 }, 'a container query and a duration token are clean')
      assert.deepStrictEqual(paneStyleDebt(badPane), { duration: 1, viewport: 2 }, 'a literal duration and two viewport layouts')
      // The shell may key its own chrome off the window; a pane recipe never may, so no listed recipe is a shell module.
      const shellRecipe = `const appControls = css.class({ display: 'flex', phone: { display: 'none', gridTemplateColumns: 'minmax(0, 1fr)' } })`
      assert.deepStrictEqual(
        paneStyleDebtOf([{ path: 'src/web/shell/chrome.ts', text: shellRecipe }], paneRecipes),
        paneStyleDebtOf([], paneRecipes),
        'the shell keeps the viewport',
      )
      assert.deepStrictEqual(
        paneRecipes.filter(recipe => shellModule.test(recipe)),
        [],
        'a shell module owns the viewport: it cannot be scanned as a pane',
      )
    })

    it.effect(
      'the ported pane recipes hold at their measured debt',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const root = path.resolve(import.meta.dirname, '..')
          const files: Array<{ path: string; text: string }> = []
          for (const recipe of paneRecipes) {
            const full = path.join(root, recipe)
            if (yield* fs.exists(full)) files.push({ path: recipe, text: yield* fs.readFileString(full) })
          }
          assert.deepStrictEqual(
            paneStyleDebtOf(files, paneRecipes),
            paneStyleBaseline,
            'a pane recipe gained a literal duration or a viewport-driven layout: size it to its box with a container query and spend a duration token, or lower its row here when the debt goes away',
          )
        }),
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
          yield* Effect.promise(() => server.transformRequest('/src/web/views/queue-component.ts'))
          const pushed = (file: string) =>
            Effect.tryPromise(() => extractor.handleHotUpdate({ file: path.join(root, file), modules: [], server })).pipe(
              Effect.map(modules => (modules ?? []).map(module => module.id)),
              Effect.catch(error => Effect.succeed([`failed: ${String(error)}`])),
            )
          assert.deepStrictEqual(yield* pushed('artifacts/desktop-01-empty.png'), [])
          assert.deepStrictEqual(yield* pushed('.runtime/home/maocode.db'), [])
          assert.deepStrictEqual(yield* pushed('src/web/shell/shell-view.ts'), ['\0yumcss:css.css'])
        }).pipe(Effect.scoped),
      // CPU-bound, no timer or watcher to wait on: it boots a Vite dev server, scans every UI source (most of the time)
      // and SSR-loads the preset on the first hot update. Linux x86-64, 2026-12-02: 3-4 s alone on two idle cores; 19 s
      // on one core of a box at load 24, of which 10-18 s is the scan. CI's 2-core VM runs two workers and timed out at 10 s.
      30_000,
    )
  })
})
