import { describe, expect, it } from '@effect/vitest'
import { frameRateFor } from '../src/theme/motion-gate.ts'

/**
 * The cap a moving decoration draws at: the one picked beside Motion (`web.theme.fps`), else its own: 24 for a WebGL
 * scene such as Koi Pond's water (a GPU process at 33 % of a core at 30 fps), 30 for a scene of placed sprites.
 */
describe('a decoration frame cap', () => {
  it('is 24 for a WebGL scene and 30 for sprites until one is picked, then the pick for both', () => {
    expect(frameRateFor({ stage: 'webgl' })).toBe(24)
    expect(frameRateFor({ stage: 'sprites' })).toBe(30)
    expect(frameRateFor({ stage: 'webgl', chosen: 60 })).toBe(60)
    expect(frameRateFor({ stage: 'sprites', chosen: 15 })).toBe(15)
  })
})
