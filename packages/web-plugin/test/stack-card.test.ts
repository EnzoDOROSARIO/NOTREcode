import { assert, describe, it } from '@effect/vitest'
import { stackReadable } from '../src/stack-card.ts'

/**
 * Owner 2026-12-11: hovering the live row's command showed a whole heredoc as its tip, taller than the window. The tip
 * holds the first lines only; focusing the text still unfolds it whole in place.
 */
describe('a stack row text tip', () => {
  it('keeps a short text whole', () => {
    assert.strictEqual(stackReadable('pnpm exec vitest run')['data-tip'], 'pnpm exec vitest run')
  })

  it('cuts a long command to its first three lines and says it was cut', () => {
    const heredoc = ["python3 - <<'EOF'", 'p = "a.ts"', 's = open(p).read()', ...Array.from({ length: 60 }, (_, index) => `line ${String(index)}`), 'EOF'].join(
      '\n',
    )
    const tip = stackReadable(heredoc)['data-tip']
    assert.strictEqual(tip, `python3 - <<'EOF'\np = "a.ts"\ns = open(p).read()…`)
  })

  it('cuts one very long line at its character limit', () => {
    const tip = stackReadable('x'.repeat(1000))['data-tip']
    assert.strictEqual(tip.length, 241)
    assert.isTrue(tip.endsWith('…'))
  })
})
