import type { InputEvent } from './keys.ts'

/** SGR 1006 uses one-based cells, button 0 for primary, bit 32 for motion and bit 64 for the wheel. */
export const decodeMouseReport = (body: string, final: string): InputEvent | undefined => {
  if ((final !== 'M' && final !== 'm') || !/^\d+;\d+;\d+$/u.test(body)) return undefined
  const [button, x, y] = body.split(';').map(Number)
  if (button === undefined || x === undefined || y === undefined || button > 127 || x < 1 || y < 1 || !Number.isSafeInteger(x) || !Number.isSafeInteger(y))
    return undefined
  const position = { x: x - 1, y: y - 1 }
  const code = button & 3
  if ((button & 64) !== 0) {
    if (final === 'm' || code > 1) return undefined
    return { _tag: 'Mouse', action: code === 0 ? 'wheel-up' : 'wheel-down', ...position }
  }
  if (code !== 0) return undefined
  return { _tag: 'Mouse', action: final === 'm' ? 'release' : (button & 32) !== 0 ? 'drag' : 'press', ...position }
}
