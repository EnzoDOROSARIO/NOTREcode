import { assert, describe, it } from '@effect/vitest'
import { maskFrameText } from '@notrecode/cli-plugin/tui'

/** What a captured frame masks so it compares on every host: the pairing lease and the machine a receipt names. */
describe('the frame mask', () => {
  it('masks the receipt’s machine and keeps the box edge in its column, whatever the host’s name length', () => {
    const short = '│  ── Answered on dev · scripted/default ──           │'
    const long = '│  ── Answered on mac-studio.home · scripted/default ──│'
    const masked = maskFrameText(`${short}\n${long}`).split('\n')
    assert.deepStrictEqual(masked, ['│  ── Answered on <machine> · scripted/default ──     │', '│  ── Answered on <machine> · scripted/default ──      │'])
    assert.deepStrictEqual(
      masked.map(line => line.length),
      [short.length, long.length],
      'the gap narrows or widens by the difference',
    )
  })

  it('masks a lease id and leaves a line without a receipt alone', () => {
    assert.strictEqual(maskFrameText('local ✓ done pair 0a1b2c3d'), 'local ✓ done pair <lease>')
    assert.strictEqual(maskFrameText('│ Model scripted/default │'), '│ Model scripted/default │')
  })
})
