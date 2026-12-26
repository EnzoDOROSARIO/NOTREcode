// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { coverNames, restoreNames } from '../src/picture.ts'

describe('a picture for the repository', () => {
  it('shows another name than the machine’s, and the page reads as before afterwards', () => {
    document.body.innerHTML = '<p>Answered on build-box.local · scripted</p><p id="short">Build-box is up</p><p id="longer">build-box-2 and rebuild-box</p>'
    const before = document.body.innerHTML
    const changed = coverNames({ names: ['build-box.local', 'build-box'], shown: 'my-machine' })
    assert.strictEqual(document.querySelector('p')?.textContent, 'Answered on my-machine · scripted')
    assert.strictEqual(document.querySelector('#short')?.textContent, 'my-machine is up')
    assert.strictEqual(document.querySelector('#longer')?.textContent, 'build-box-2 and rebuild-box', 'another name that holds it stays')
    restoreNames(changed, 'my-machine')
    assert.strictEqual(document.body.innerHTML, before)
  })

  it('leaves what the page wrote while the picture was taken', () => {
    document.body.innerHTML = '<p>on build-box</p>'
    const changed = coverNames({ names: ['build-box'], shown: 'my-machine' })
    const text = document.querySelector('p')?.firstChild
    if (!(text instanceof Text)) return assert.fail('the paragraph holds text')
    text.data = 'on another server'
    restoreNames(changed, 'my-machine')
    assert.strictEqual(document.body.textContent, 'on another server')
  })
})
