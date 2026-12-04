// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { MermaidDocument } from '@maocode/web-plugin/diagram-frame'

const source = 'flowchart LR\n  A --> B'
const hostile = 'flowchart LR\n  A["</pre><img src=x onerror=alert(1)><script>alert(2)</script>"] --> B'

describe('markdown mermaid renderer', () => {
  it('keeps escaped source as code in a document with no script or network access', () => {
    const html = MermaidDocument.code(hostile)
    assert.include(html, "default-src 'none'; script-src 'none'")
    assert.include(html, '&lt;/pre&gt;&lt;img src=x onerror=alert(1)&gt;')
    assert.notInclude(html, '</pre><img')
    assert.notInclude(html, '<script')
    assert.notInclude(html, 'cdn.jsdelivr.net')
    assert.include(MermaidDocument.code(source), '<pre><code>flowchart LR\n  A --&gt; B</code></pre>')
  })

  it('renders a real diagram from the local Pele package with no script, links or images', async () => {
    const html = await MermaidDocument.diagram(`${hostile}\nclick A "https://example.invalid"`)
    assert.isNotNull(html)
    const doc = new DOMParser().parseFromString(html ?? '', 'text/html')
    assert.isNotNull(doc.querySelector('svg'))
    assert.isNull(doc.querySelector('script, a, img, image, [onerror]'))
    assert.include(doc.querySelector('svg')?.textContent, 'B')
    assert.notInclude(html, 'example.invalid')
  })

  it('does not replace the code if Pele cannot parse or support the diagram', async () => {
    assert.isNull(await MermaidDocument.diagram('unknown diagram\n  A --> B'))
    assert.isNull(await MermaidDocument.diagram('flowchart LR\n  A["unterminated'))
  })
})
