// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { mountCode, overflowsRight } from '../src/code-view-cm.ts'

/**
 * The phone head's reading density (`rowHeight` in `CodeDoc`): the code and diff rows take the row height it passes,
 * the text reads at 13 px, the hunk header is quiet on no tint and the right-edge fade is short.
 */

const noop = { onPlace: () => undefined, onComment: () => undefined }

const mount = (rowHeight?: number) => {
  const parent = document.createElement('div')
  document.body.append(parent)
  const handle = mountCode(
    parent,
    {
      path: 'src/a.ts',
      base: 'const a = 1\nconst b = 2\n',
      head: 'const a = 1\nconst b = 3\n',
      layout: 'unified',
      collapse: true,
      highlightMax: 0,
      ...(rowHeight === undefined ? {} : { rowHeight }),
    },
    noop,
  )
  return { parent, handle }
}

describe('the code view’s phone density', () => {
  it('reads code rows at the height the viewer passes, with 13 px text, the quiet hunk header and the short fade', () => {
    const { parent, handle } = mount(24)
    try {
      const editor = parent.querySelector<HTMLElement>('.cm-editor')
      assert.isNotNull(editor)
      assert.strictEqual(editor?.style.getPropertyValue('--code-view-row-height'), '24px')
      assert.strictEqual(editor?.style.getPropertyValue('--code-view-fade-width'), '12px')
      assert.strictEqual(editor?.style.getPropertyValue('--code-view-hunk-bg'), 'var(--notre-color-bg-code)')
      assert.strictEqual(editor?.style.getPropertyValue('--code-view-hunk-fg'), 'var(--notre-color-fg-muted)')
      assert.include(editor?.style.fontSize ?? '', 'var(--notre-text-sm)')
      assert.isNotNull(parent.querySelector('[data-code-hunk]'), 'the hunk header is drawn')
    } finally {
      handle.destroy()
      parent.remove()
    }
  })

  it('leaves a desktop view without the phone density', () => {
    const { parent, handle } = mount()
    try {
      const editor = parent.querySelector<HTMLElement>('.cm-editor')
      assert.isNotNull(editor)
      assert.strictEqual(editor?.style.getPropertyValue('--code-view-row-height'), '')
      assert.strictEqual(editor?.style.getPropertyValue('--code-view-fade-width'), '')
    } finally {
      handle.destroy()
      parent.remove()
    }
  })

  it('flags the fade only when the content really overflows to the right', () => {
    const scroll = (clientWidth: number, scrollWidth: number, scrollLeft: number) => ({ clientWidth, scrollWidth, scrollLeft })
    assert.isFalse(overflowsRight(scroll(300, 300, 0)), 'a row that fits has no fade')
    assert.isFalse(overflowsRight(scroll(300, 301, 0)), 'a subpixel rounding is not an overflow')
    assert.isFalse(overflowsRight(scroll(0, 0, 0)), 'an unlaid editor has no fade')
    assert.isTrue(overflowsRight(scroll(300, 320, 0)), 'a row past the edge fades')
    assert.isFalse(overflowsRight(scroll(300, 320, 20)), 'scrolled to its end, the row has no fade')
  })
})
