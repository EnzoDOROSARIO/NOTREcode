// @vitest-environment happy-dom
import { UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Schema } from 'effect'
import { parseBlocks } from '../src/web/markdown-blocks.ts'
import { MermaidDiagram, markdownNodes } from '../src/web/views/markdown-view.ts'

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
      s.expect(Locator.attr('data-mermaid', 'ready')).toHaveAttribute('title', 'Diagram')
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
