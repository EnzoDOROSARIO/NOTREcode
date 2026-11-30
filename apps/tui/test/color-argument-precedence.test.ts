import { assert, describe, it } from '@effect/vitest'
import { parseArguments } from '../src/arguments.ts'

/**
 * `--color auto` asks for the terminal's own answer again, so it clears whatever an earlier `--color` picked: the last
 * flag wins. Treating `auto` as a no-op would leave `mao tui --color none --color auto` colorless on a 256-color
 * terminal, which is the opposite of what the flag says.
 */

const colorOf = (argv: ReadonlyArray<string>, env: Readonly<Record<string, string | undefined>>) => {
  const parsed = parseArguments(argv, env)
  assert.strictEqual(parsed._tag, 'Run', `expected a run, got ${parsed._tag}`)
  return parsed._tag === 'Run' ? parsed.options.color : undefined
}

const xterm256 = { TERM: 'xterm-256color' }

describe('--color precedence', () => {
  it('a later auto resets an earlier depth to what the terminal reports', () => {
    assert.strictEqual(colorOf(['--color', 'none', '--color', 'auto'], xterm256), '256')
    assert.strictEqual(colorOf(['--color', '16', '--color', 'auto'], { TERM: 'xterm-256color', COLORTERM: 'truecolor' }), 'truecolor')
    assert.strictEqual(colorOf(['--color', 'none', '--color', 'auto'], { TERM: 'screen' }), '16')
  })

  it('a later depth overrides an earlier auto, and none overrides the detected answer', () => {
    assert.strictEqual(colorOf(['--color', 'auto', '--color', 'none'], xterm256), 'none')
    assert.strictEqual(colorOf(['--color', 'auto', '--color', '256'], xterm256), '256')
  })

  it('the reset reads NO_COLOR and TERM again, so auto last can end colorless', () => {
    assert.strictEqual(colorOf(['--color', 'truecolor', '--color', 'auto'], { ...xterm256, NO_COLOR: '1' }), 'none')
    assert.strictEqual(colorOf(['--color', '256', '--color', 'auto'], { TERM: 'dumb' }), 'none')
  })

  it('auto alone, or no flag at all, keeps the environment detection', () => {
    assert.strictEqual(colorOf(['--color', 'auto'], xterm256), '256')
    assert.strictEqual(colorOf([], xterm256), '256')
    assert.strictEqual(colorOf([], { TERM: 'xterm-256color', NO_COLOR: '' }), '256')
  })

  it('an invalid value is still the same error, and never resets', () => {
    const parsed = parseArguments(['--color', 'auto', '--color', 'orange'], xterm256)
    assert.deepInclude(parsed, { _tag: 'Invalid', message: '--color takes auto, truecolor, 256, 16 or none, not orange.' })
  })
})
