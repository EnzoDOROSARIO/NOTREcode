// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { PagePick } from '../src/pick.ts'

const fixture = () => {
  document.body.innerHTML = [
    '<form data-part="composer" data-notre-source="apps/web/src/web/views/composer-view.ts:12" data-notre-component="Composer">',
    '  <input id="token" value="hunter2">',
    '  <div contenteditable="true">secret draft</div>',
    '  <span data-webmcp-sensitive>sk-private</span>',
    '  <button id="send" type="submit" aria-label="Send" data-notre-source="apps/web/src/web/views/composer-view.ts:30" data-notre-component="Composer">',
    '    <svg><path></path></svg><span id="label">Send now</span>',
    '  </button>',
    '</form>',
  ].join('')
  const byId = (id: string) => {
    const found = document.getElementById(id)
    if (found === null) throw new Error(`fixture lacks #${id}`)
    return found
  }
  return { byId }
}

describe('page.pick (V4)', () => {
  it('picks the control around the hit, never a field, and captures no value, draft or private text', async () => {
    const { byId } = fixture()
    assert.strictEqual(PagePick.pickable(byId('label')), byId('send'), 'a hit inside a button picks the button')
    assert.isUndefined(PagePick.pickable(byId('token')), 'a field is never picked')
    const form = byId('send').closest('form')
    if (form === null) return
    const captured = await PagePick.captureOf(form)
    const text = JSON.stringify(captured)
    for (const secret of ['hunter2', 'secret draft', 'sk-private']) assert.notInclude(text, secret)
    assert.include(captured.text, 'Send now')
    const send = await PagePick.captureOf(byId('send'))
    assert.deepInclude(send, {
      tag: 'button',
      selector: '#send',
      source: { file: 'apps/web/src/web/views/composer-view.ts', line: 30 },
      component: 'Composer',
      components: ['Composer'],
      part: 'composer',
      name: 'Send',
    })
    assert.deepStrictEqual(send.props, { type: 'submit', 'aria-label': 'Send' })
  })

  it('answers the clicked element and swallows that click, so the button underneath is not pressed', async () => {
    const { byId } = fixture()
    let pressed = 0
    byId('send').addEventListener('click', () => {
      pressed += 1
    })
    const tool = PagePick.tool({ document: () => document })
    const answering = tool.execute({})
    assert.isNotNull(document.querySelector(`[${PagePick.overlayAttribute}]`), 'the crosshair overlay is up')
    const label = byId('label')
    label.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, isPrimary: true, button: 0 }))
    label.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    const answer = await answering
    assert.isUndefined(answer.isError)
    assert.deepInclude(answer.structuredContent?.['picked'], { selector: '#send', component: 'Composer' })
    assert.strictEqual(pressed, 0, 'the pick swallowed the click')
    assert.isNull(document.querySelector(`[${PagePick.overlayAttribute}]`), 'the overlay is gone')
    label.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    assert.strictEqual(pressed, 1, 'the next click presses as usual')
  })

  it('Esc ends the pick with no element', async () => {
    fixture()
    const answering = PagePick.tool({ document: () => document }).execute({})
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    const answer = await answering
    assert.isTrue(answer.isError)
    assert.include(answer.content[0]?.text ?? '', 'picked nothing')
  })
})
