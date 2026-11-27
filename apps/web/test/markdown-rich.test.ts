import { assert, describe, it } from '@effect/vitest'
import { Scene } from 'foldkit/test'
import { markdownView, parseBlocks } from '../src/web/markdown-rich.ts'

describe('rich markdown', () => {
  const markdownScene = (source: string, steps: ReadonlyArray<Scene.SceneStep<Record<string, never>, never, undefined>> = []) =>
    Scene.scene<Record<string, never>, never>(
      {
        update: model => ({ model }),
        view: (_model, h) => h.div([], markdownView(source, h)),
      },
      Scene.given({}),
      ...steps,
    )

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

  it('keeps a table inside the prose column, scrolling sideways instead of widening it', () => {
    markdownScene('| Name | Count |\n| :--- | ---: |\n| alpha | 1 |', [
      Scene.expect(Scene.selector('[data-markdown-table]')).toHaveAttr('data-markdown-table', 'scroll'),
      Scene.expect(Scene.selector('table')).toExist(),
      Scene.expect(Scene.role('columnheader', { name: 'Name' })).toExist(),
      Scene.expect(Scene.role('cell', { name: '1' })).toHaveAttr('data-align', 'right'),
    ])
  })

  it('draws external links in a new tab without an opener, and keeps file paths out of the address bar', () => {
    markdownScene('Read [the docs](https://example.com/a) and [main](src/web/main.ts).', [
      Scene.expect(Scene.selector('a[href="https://example.com/a"]')).toHaveAttr('target', '_blank'),
      Scene.expect(Scene.selector('a[href="https://example.com/a"]')).toHaveAttr('rel', 'noopener'),
      Scene.expect(Scene.selector('a[href="src/web/main.ts"]')).toBeAbsent(),
      Scene.expect(Scene.selector('code[data-file-path="src/web/main.ts"]')).toExist(),
    ])
  })

  it('keeps a hostile payload inert: no element, no script URL', () => {
    markdownScene('[click](javascript:alert(1)) <img src=x onerror=alert(2)> <script>alert(3)</script> [data](data:text/html,<b>x</b>)', [
      Scene.expect(Scene.selector('a')).toBeAbsent(),
      Scene.expect(Scene.selector('img')).toBeAbsent(),
      Scene.expect(Scene.selector('script')).toBeAbsent(),
      Scene.expect(Scene.selector('b')).toBeAbsent(),
    ])
  })

  it('draws a closed mermaid fence as a sandboxed frame, its source kept inside as the fallback', () => {
    markdownScene('Before\n\n```mermaid\nflowchart LR\n  A --> B\n```', [
      Scene.expect(Scene.selector('iframe[data-mermaid="ready"]')).toExist(),
      Scene.expect(Scene.selector('iframe[data-mermaid="ready"]')).toHaveAttr('sandbox', 'allow-scripts'),
      Scene.expect(Scene.selector('iframe[data-mermaid="ready"]')).toHaveAttr('title', 'Diagram'),
    ])
  })

  it('leaves a streaming mermaid fence as code until its closing fence arrives', () => {
    markdownScene('```mermaid\nflowchart LR\n  A --> B', [
      Scene.expect(Scene.selector('iframe')).toBeAbsent(),
      Scene.expect(Scene.selector('pre[data-language="mermaid"]')).toExist(),
    ])
  })
})
