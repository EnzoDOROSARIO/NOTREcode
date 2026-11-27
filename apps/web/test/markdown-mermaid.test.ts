// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { mermaidDocument } from '../src/web/markdown-mermaid.ts'

describe('markdown mermaid renderer', () => {
  const hostile = 'flowchart LR\n  A["</pre><img src=x onerror=alert(1)><script>alert(2)</script>"] --> B'

  it('builds a sandboxed document that pins the Mermaid build and escapes the source', () => {
    const document = mermaidDocument(hostile)
    assert.include(document, 'https://cdn.jsdelivr.net/npm/mermaid@11.4.1/dist/mermaid.esm.min.mjs')
    assert.include(document, "securityLevel:'strict'")
    assert.include(document, "default-src 'none'")
    assert.include(document, "script-src 'unsafe-inline' https://cdn.jsdelivr.net")
    assert.include(document, '&lt;/pre&gt;&lt;img src=x onerror=alert(1)&gt;')
    assert.notInclude(document, '</pre><img')
    assert.notInclude(document, '<script>alert(2)</script>')
  })

  it('keeps the source as the code fallback until (or unless) the renderer replaces it', () => {
    const document = mermaidDocument('flowchart LR\n  A --> B')
    assert.include(document, '<pre class="mermaid">flowchart LR\n  A --&gt; B</pre>')
  })
})
