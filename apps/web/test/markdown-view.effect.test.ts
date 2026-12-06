// @vitest-environment happy-dom
import { UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Schema } from 'effect'
import { InlineRefs } from '@maocode/web-plugin/inline-refs'
import { linkTarget, parseBlocks } from '@maocode/web-plugin/markdown-blocks'
import { MermaidDiagram } from '@maocode/web-plugin/diagram-frame'
import { CodeHighlight, type MarkdownRefs, markdownNodes } from '@maocode/web-plugin/markdown'
import { pageSlots } from '@maocode/web-plugin/page-sources'

/** The timeline's Markdown on Effect UI (`views/markdown-view.ts`): the parser's blocks drawn as elements, never HTML. */
const Prose = Html.component({
  name: 'Prose',
  props: Schema.Struct({ source: Schema.String }),
  model: Schema.String,
  message: UiSchema.TaggedEnum({}),
}).make({
  init: $ => $.set($.props.source),
  update: {},
  view: (h, source) => h.div.children(...markdownNodes(h, source)),
})

const drawn = (source: string) => HtmlScene.make(Prose, { source })

describe('markdown on Effect UI', () => {
  it('parses a GFM table into its header, alignment and rows', () => {
    assert.deepStrictEqual(parseBlocks('| Name | Count |\n| :--- | ---: |\n| `a` | 1 |\n| b | 2 |'), [
      {
        _tag: 'Table',
        header: ['Name', 'Count'],
        align: ['left', 'right'],
        rows: [
          ['`a`', '1'],
          ['b', '2'],
        ],
      },
    ])
  })

  it.effect('keeps a table inside the prose column, scrolling sideways instead of widening it', () =>
    Effect.gen(function* () {
      const s = yield* drawn('| Name | Count |\n| :--- | ---: |\n| alpha | 1 |')
      s.expect(Locator.attr('data-markdown-table', 'scroll')).toExist()
      s.expect(HtmlLocator.role('columnheader', { name: 'Name' })).toExist()
      s.expect(HtmlLocator.role('cell', { name: '1' })).toHaveAttribute('data-align', 'right')
    }),
  )

  it.effect('draws external links in a new tab without an opener, and keeps file paths out of the address bar', () =>
    Effect.gen(function* () {
      const s = yield* drawn('Read [the docs](https://example.com/a) and [main](src/web/main.ts).')
      s.expect(HtmlLocator.role('link', { name: 'the docs' })).toHaveAttribute('target', '_blank')
      s.expect(HtmlLocator.role('link', { name: 'the docs' })).toHaveAttribute('rel', 'noopener')
      s.expect(Locator.attr('href', 'src/web/main.ts')).toBeAbsent()
      s.expect(Locator.attr('data-file-path', 'src/web/main.ts')).toExist()
    }),
  )

  it.effect('keeps a hostile payload inert: no link, no image, no script', () =>
    Effect.gen(function* () {
      const s = yield* drawn('[click](javascript:alert(1)) <img src=x onerror=alert(2)> <script>alert(3)</script> [data](data:text/html,<b>x</b>)')
      s.expect(HtmlLocator.role('link')).toBeAbsent()
      s.expect(HtmlLocator.role('img')).toBeAbsent()
      s.expect(Locator.text('<script>alert(3)</script>', { exact: false })).toExist()
    }),
  )

  it.effect('draws a closed mermaid fence as a sandboxed frame, its source kept inside as the fallback', () =>
    Effect.gen(function* () {
      const s = yield* drawn('Before\n\n```mermaid\nflowchart LR\n  A --> B\n```')
      s.expectMount(MermaidDiagram({ source: 'flowchart LR\n  A --> B' }))
      s.expect(Locator.attr('data-mermaid', 'ready')).toHaveAttribute('sandbox', '')
      s.expect(Locator.attr('data-mermaid', 'ready')).toHaveAttribute('aria-label', 'Diagram')
    }),
  )

  // One highlighter for every view (`@maocode/web-plugin/highlight`): a closed fence in a language it knows is coloured
  // once its text is final; a fence still streaming, or in a language it does not know, stays plain text.
  it.effect('highlights a closed fence in a language the highlighter knows, and leaves a streaming or unknown one plain', () =>
    Effect.gen(function* () {
      const closed = yield* drawn('```ts\nconst a = 1\n```')
      closed.expectMount(CodeHighlight({ code: 'const a = 1', language: 'ts' }))
      closed.expect(Locator.attr('data-language', 'ts')).toHaveText('const a = 1')
      const streaming = yield* drawn('```ts\nconst a = 1')
      streaming.expect(Locator.attr('data-language', 'ts')).toHaveText('const a = 1')
      const unknown = yield* drawn('```text\nplain words\n```')
      unknown.expect(Locator.attr('data-language', 'text')).toHaveText('plain words')
    }),
  )

  it.effect('leaves a streaming mermaid fence as code until its closing fence arrives', () =>
    Effect.gen(function* () {
      const s = yield* drawn('```mermaid\nflowchart LR\n  A --> B')
      s.expect(Locator.attr('data-mermaid', 'ready')).toBeAbsent()
      s.expect(Locator.attr('data-language', 'mermaid')).toExist()
    }),
  )
})

/**
 * What a message names beside its Markdown (`inline-refs.ts`): a `jj:` revision a plugin draws, and the images the
 * timeline previews — drawn through the refs the page passes, and plain text and code without them.
 */
const Refs = UiSchema.TaggedEnum({})
const refs: MarkdownRefs<typeof Refs.Type> = {
  token: () => null,
  image: () => [],
}
const RefProse = Html.component({
  name: 'RefProse',
  props: Schema.Struct({ source: Schema.String }),
  model: Schema.String,
  message: Refs,
}).make({
  init: $ => $.set($.props.source),
  update: {},
  view: (h, source) =>
    h.div.children(
      ...markdownNodes(h, source, {
        token: token => (token.scheme === 'jj' ? [h.mark.attr('data-token', token.value).children('revision')] : refs.token(token)),
        image: (image, label) => [
          h.span
            .attr('data-image', image.uri)
            .attr('data-name', image.name)
            .children(...label),
        ],
      }),
    ),
})

describe('what a message names', () => {
  it('reads revisions and images from code spans and bare text, and leaves paths, URLs and times alone', () => {
    assert.deepStrictEqual(InlineRefs.of('jj:kxqpmzvw'), { _tag: 'Token', scheme: 'jj', value: 'kxqpmzvw' })
    assert.deepStrictEqual(InlineRefs.of('shots/after.png'), { _tag: 'Image', uri: 'shots/after.png', name: 'after.png' })
    assert.deepStrictEqual(InlineRefs.of('https://example.com/a%20b.webp?x=1'), { _tag: 'Image', uri: 'https://example.com/a%20b.webp?x=1', name: 'a b.webp' })
    assert.strictEqual(InlineRefs.of('file:///etc/a.png'), null)
    assert.strictEqual(InlineRefs.of('src/web/main.ts'), null)
    assert.deepStrictEqual(
      InlineRefs.imagesOf(
        'See [the shot](shots/a.png), `shots/b.jpg`, artifact:0123456789ab and https://x.dev/c.gif; src/a.ts:12 at 10:30, again shots/a.png.',
      ),
      [
        { uri: 'shots/a.png', name: 'a.png' },
        { uri: 'shots/b.jpg', name: 'b.jpg' },
        { uri: 'artifact:0123456789ab', name: 'artifact:0123456789ab' },
        { uri: 'https://x.dev/c.gif', name: 'c.gif' },
      ],
    )
  })

  it.effect('draws a claimed token and every image through the refs, and keeps what nobody claims as written', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(RefProse, {
        source: 'Landed in `jj:kxqp` (and jj:mtkz). Look at [the shot](shots/a.png) or `docs/b.png`; `node:fs` stays code, see src/a.ts:12.',
      })
      s.expect(Locator.attr('data-token')).toHaveCount(2)
      s.expect(Locator.attr('data-token', 'mtkz')).toHaveText('revision')
      s.expect(Locator.attr('data-image', 'shots/a.png')).toHaveText('the shot')
      s.expect(Locator.attr('data-image', 'docs/b.png')).toHaveText('docs/b.png')
      s.expect(Locator.attr('data-image', 'docs/b.png')).toHaveAttribute('data-name', 'b.png')
      s.expect(Locator.text('node:fs')).toExist()
      s.expect(Locator.attr('data-file-path')).toBeAbsent()
      s.expect(Locator.tag('p')).toHaveText(/see src\/a\.ts:12\./u)
    }),
  )

  it.effect('without refs, a message draws exactly as before: code stays code, an image link stays a workspace path', () =>
    Effect.gen(function* () {
      const s = yield* drawn('Landed in `jj:kxqp`; look at [the shot](shots/a.png).')
      s.expect(Locator.text('jj:kxqp')).toExist()
      s.expect(Locator.attr('data-file-path', 'shots/a.png')).toHaveText('the shot')
      s.expect(Locator.attr('data-image')).toBeAbsent()
    }),
  )
})

/**
 * A file path an answer links to (additions A2): drawn through the refs' `path` with its line read from `:42` or `#L42`,
 * so the page draws a button when a plugin's opener claims it; with no `path` ref, or a `null` answer, it stays code.
 */
describe('a file path an answer links to', () => {
  const PathProse = Html.component({
    name: 'PathProse',
    props: Schema.Struct({ source: Schema.String }),
    model: Schema.String,
    message: Refs,
  }).make({
    init: $ => $.set($.props.source),
    update: {},
    view: (h, source) =>
      h.div.children(
        ...markdownNodes(h, source, {
          ...refs,
          path: (target, label) =>
            target.path.endsWith('.md')
              ? null
              : [
                  h.button
                    .attr('data-opens', target.path)
                    .attr('data-line', String(target.line ?? ''))
                    .children(...label),
                ],
        }),
      ),
  })

  it('reads the line a link names after the path', () => {
    assert.deepStrictEqual(linkTarget('src/a.ts:42'), { _tag: 'Path', path: 'src/a.ts', line: 42 })
    assert.deepStrictEqual(linkTarget('src/a.ts#L7'), { _tag: 'Path', path: 'src/a.ts', line: 7 })
    assert.deepStrictEqual(linkTarget('src/a.ts'), { _tag: 'Path', path: 'src/a.ts', line: undefined })
  })

  it.effect('draws what the path ref answers, and code where it answers none', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PathProse, { source: 'See [add](src/add.ts:42) and [the notes](NOTES.md).' })
      s.expect(Locator.attr('data-opens', 'src/add.ts')).toHaveText('add')
      s.expect(Locator.attr('data-opens', 'src/add.ts')).toHaveAttribute('data-line', '42')
      s.expect(Locator.attr('data-file-path', 'NOTES.md')).toHaveText('the notes')
    }),
  )
})

/**
 * A fenced block as plugins extend it (additions A6): the buttons the refs' `codeActions` answer before Copy, and the
 * items of `markdown.code:<language>` in place of the code, both only once the closing fence arrives.
 */
describe('a fenced code block plugins extend', () => {
  const CodeProse = Html.component({
    name: 'CodeProse',
    props: Schema.Struct({ source: Schema.String }),
    model: Schema.String,
    message: Refs,
  }).make({
    init: $ => $.set($.props.source),
    update: {},
    view: (h, source) =>
      h.div.children(
        ...markdownNodes(h, source, {
          ...refs,
          threadId: 't1',
          codeActions: block => (block.language === 'sh' ? [h.button.attr('data-run', block.text).children('Run')] : []),
        }),
      ),
  })

  it.effect('draws the actions the refs answer before Copy, once the fence closes', () =>
    Effect.gen(function* () {
      const closed = yield* HtmlScene.make(CodeProse, { source: '```SH\nls -la\n```\n\n```ts\nconst a = 1\n```' })
      closed.expectMount(CodeHighlight({ code: 'ls -la', language: 'SH' }))
      closed.expectMount(CodeHighlight({ code: 'const a = 1', language: 'ts' }))
      closed.expect(Locator.attr('data-run', 'ls -la')).toHaveText('Run')
      closed.expect(Locator.attr('data-run')).toHaveCount(1)
      closed.expect(Locator.attr('data-copy-code')).toHaveCount(2)
      const streaming = yield* HtmlScene.make(CodeProse, { source: '```sh\nls -la' })
      streaming.expect(Locator.attr('data-run')).toBeAbsent()
      streaming.expect(Locator.attr('data-copy-code')).toExist()
    }),
  )

  it.effect("draws a language's slot items in place of its code, the code kept hidden for Copy, and leaves other blocks alone", () =>
    Effect.gen(function* () {
      const asked: Array<{ readonly slot: string; readonly params: Readonly<Record<string, string>> }> = []
      pageSlots.provide({
        ordered: (slot, params) => {
          asked.push({ slot, params })
          return slot === 'markdown.code:csv' ? [{ id: 'tables.csv' }] : []
        },
        load: () => Promise.resolve(undefined),
        version: () => 1,
        subscribe: () => () => undefined,
      })
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => pageSlots.provide({ ordered: () => [], load: () => Promise.resolve(undefined), version: () => 0, subscribe: () => () => undefined })),
      )
      const s = yield* HtmlScene.make(CodeProse, {
        source: '```csv\na,b\n1,2\n```\n\n```ts\nconst a = 1\n```\n\n```csv\na,b\n1,2\n```\n\n```csv\nc,d',
      })
      // Two blocks of one language, even with the same code, are two items: each its own child of the view.
      s.expectMount(CodeHighlight({ code: 'const a = 1', language: 'ts' }))
      s.expect(Locator.attr('data-code-drawn', 'csv')).toHaveCount(2)
      s.expect(Locator.attr('data-slot-item', 'tables.csv')).toHaveCount(2)
      s.expect(Locator.attr('data-language', 'csv')).toHaveCount(3)
      s.expect(Locator.attr('hidden')).toHaveCount(2)
      s.expect(Locator.attr('data-copy-code')).toHaveCount(4)
      assert.deepInclude(asked, { slot: 'markdown.code:csv', params: { threadId: 't1', language: 'csv', text: 'a,b\n1,2' } })
      assert.isFalse(
        asked.some(each => each.params['text'] === 'c,d'),
        'a streaming block asks no plugin to draw it',
      )
    }).pipe(Effect.scoped),
  )
})
