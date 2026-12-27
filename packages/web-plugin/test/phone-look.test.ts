// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { phoneLookCss } from '../src/phone-look-css.ts'
import { PhoneLook } from '../src/phone-look.ts'

const root = () => document.documentElement
const sheets = () => document.querySelectorAll('#notre-phone-look').length

describe('the floating phone look', () => {
  it('paints only under its own attribute, so a page without it draws what it did', () => {
    const outer = phoneLookCss
      .replaceAll(/\/\*[\s\S]*?\*\//gu, '')
      .split('\n')
      .filter(line => /^( {2})?\S.*\{$/u.test(line) && !line.includes('@media'))
      .map(line => line.trim())
    const nested = phoneLookCss.split('\n').filter(line => /^ {4}[^ ].*\{/u.test(line))
    assert.match(phoneLookCss.trim(), /^@media \(max-width: 767px\) \{[\s\S]*\n\}$/u, 'one phone-width block holds every rule')
    assert.strictEqual(phoneLookCss.split('\n').filter(line => line === '}').length, 1, 'nothing follows that block')
    assert.isAbove(outer.length, 0)
    for (const selector of outer) assert.match(selector, /^(:root\[data-phone-look\]|&)/u)
    for (const selector of nested) assert.match(selector.trim(), /^&/u)
  })

  it.effect('turns on and off on the open page, writes its rules once and is remembered by this browser', () =>
    Effect.gen(function* () {
      assert.isFalse(PhoneLook.remembered())
      assert.isUndefined(PhoneLook.sheet())
      assert.strictEqual(sheets(), 0, 'nothing of the look is in the page before it is on')

      assert.isTrue(yield* PhoneLook.set(true))
      assert.isTrue(yield* PhoneLook.set(true))
      assert.isTrue(root().hasAttribute('data-phone-look'))
      assert.strictEqual(sheets(), 1)
      assert.isTrue(PhoneLook.remembered())

      assert.isFalse(yield* PhoneLook.set(false))
      assert.isFalse(root().hasAttribute('data-phone-look'))
      assert.isUndefined(PhoneLook.sheet())
      assert.isFalse(PhoneLook.remembered())
    }),
  )
})
