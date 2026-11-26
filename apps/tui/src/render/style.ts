/**
 * Cell styles and their SGR encoding at each color depth. A style is a small value object; cells compare styles by
 * `styleKey`, so the diff only re-emits SGR where the visible attributes change.
 */

export type ColorDepth = 'truecolor' | '256' | '16' | 'none'

export interface Rgb {
  readonly r: number
  readonly g: number
  readonly b: number
}

export interface Style {
  readonly fg?: Rgb | undefined
  readonly bg?: Rgb | undefined
  readonly bold?: boolean | undefined
  readonly dim?: boolean | undefined
  readonly italic?: boolean | undefined
  readonly underline?: boolean | undefined
  readonly inverse?: boolean | undefined
}

export const plain: Style = {}

const hex = (color: Rgb | undefined) => (color === undefined ? '' : `${color.r},${color.g},${color.b}`)

const styleKey = (style: Style): string =>
  `${hex(style.fg)}|${hex(style.bg)}|${style.bold === true ? 'b' : ''}${style.dim === true ? 'd' : ''}${style.italic === true ? 'i' : ''}${style.underline === true ? 'u' : ''}${style.inverse === true ? 'v' : ''}`

const rgb = (value: string): Rgb => {
  const parsed = Number.parseInt(value.replace('#', ''), 16)
  return { r: (parsed >> 16) & 0xff, g: (parsed >> 8) & 0xff, b: parsed & 0xff }
}

const cubeLevels = [0, 95, 135, 175, 215, 255]

const nearestCube = (channel: number) => {
  let best = 0
  for (let index = 1; index < cubeLevels.length; index++)
    if (Math.abs((cubeLevels[index] ?? 0) - channel) < Math.abs((cubeLevels[best] ?? 0) - channel)) best = index
  return best
}

const distance = (a: Rgb, b: Rgb) => (a.r - b.r) ** 2 + (a.g - b.g) ** 2 + (a.b - b.b) ** 2

/** The xterm 256-color index closest to `color`: the 6×6×6 cube or the 24-step gray ramp, whichever is nearer. */
const to256 = (color: Rgb): number => {
  const r = nearestCube(color.r)
  const g = nearestCube(color.g)
  const b = nearestCube(color.b)
  const cube = { r: cubeLevels[r] ?? 0, g: cubeLevels[g] ?? 0, b: cubeLevels[b] ?? 0 }
  const average = Math.round((color.r + color.g + color.b) / 3)
  const grayIndex = Math.min(23, Math.max(0, Math.round((average - 8) / 10)))
  const gray = 8 + grayIndex * 10
  return distance(color, { r: gray, g: gray, b: gray }) < distance(color, cube) ? 232 + grayIndex : 16 + 36 * r + 6 * g + b
}

const basic: ReadonlyArray<Rgb> = [
  { r: 0, g: 0, b: 0 },
  { r: 205, g: 49, b: 49 },
  { r: 13, g: 188, b: 121 },
  { r: 229, g: 229, b: 16 },
  { r: 36, g: 114, b: 200 },
  { r: 188, g: 63, b: 188 },
  { r: 17, g: 168, b: 205 },
  { r: 229, g: 229, b: 229 },
  { r: 102, g: 102, b: 102 },
  { r: 241, g: 76, b: 76 },
  { r: 35, g: 209, b: 139 },
  { r: 245, g: 245, b: 67 },
  { r: 59, g: 142, b: 234 },
  { r: 214, g: 112, b: 214 },
  { r: 41, g: 184, b: 219 },
  { r: 255, g: 255, b: 255 },
]

/** The closest of the 16 ANSI colors (VS Code's palette as the reference). */
const to16 = (color: Rgb): number => {
  let best = 0
  for (let index = 1; index < basic.length; index++) if (distance(color, basic[index] ?? color) < distance(color, basic[best] ?? color)) best = index
  return best
}

/** The RGB of a 16-color index: what `to16` picked, so a pre-snapped style re-encodes to the same index. */
const from16 = (index: number): Rgb => basic[index] ?? basic[0] ?? { r: 0, g: 0, b: 0 }

/** The RGB of an xterm 256-color index: the 6×6×6 cube or the 24-step gray ramp (the inverse of `to256`). */
const from256 = (index: number): Rgb => {
  if (index >= 232) {
    const gray = 8 + (index - 232) * 10
    return { r: gray, g: gray, b: gray }
  }
  const cube = Math.max(0, index - 16)
  return { r: cubeLevels[Math.floor(cube / 36)] ?? 0, g: cubeLevels[Math.floor(cube / 6) % 6] ?? 0, b: cubeLevels[cube % 6] ?? 0 }
}

const colorCode = (color: Rgb, depth: ColorDepth, layer: 'fg' | 'bg'): string => {
  if (depth === 'truecolor') return `${layer === 'fg' ? 38 : 48};2;${color.r};${color.g};${color.b}`
  if (depth === '256') return `${layer === 'fg' ? 38 : 48};5;${to256(color)}`
  const index = to16(color)
  const base = layer === 'fg' ? 30 : 40
  return index < 8 ? `${base + index}` : `${base + 60 + index - 8}`
}

/** The full SGR sequence for `style` (always starting from a reset, so no attribute leaks from the previous cell). */
const sgr = (style: Style, depth: ColorDepth): string => {
  const codes = ['0']
  if (style.bold === true) codes.push('1')
  if (style.dim === true) codes.push('2')
  if (style.italic === true) codes.push('3')
  if (style.underline === true) codes.push('4')
  if (style.inverse === true) codes.push('7')
  if (depth !== 'none') {
    if (style.fg !== undefined) codes.push(colorCode(style.fg, depth, 'fg'))
    if (style.bg !== undefined) codes.push(colorCode(style.bg, depth, 'bg'))
  }
  return `\u001b[${codes.join(';')}m`
}

/**
 * The color depth the environment asks for: `NO_COLOR` or `TERM=dumb` → none, `COLORTERM=truecolor|24bit` →
 * truecolor, a `256color` TERM → 256, else 16. An explicit choice (`--color`) wins.
 */
export const detectColorDepth = (env: Readonly<Record<string, string | undefined>>): ColorDepth => {
  if (env['NO_COLOR'] !== undefined && env['NO_COLOR'] !== '') return 'none'
  const term = env['TERM'] ?? ''
  if (term === 'dumb') return 'none'
  const colorterm = (env['COLORTERM'] ?? '').toLowerCase()
  if (colorterm === 'truecolor' || colorterm === '24bit') return 'truecolor'
  if (term.includes('256color')) return '256'
  return '16'
}

/** RGB colors, their nearest 256- and 16-color indexes, and the SGR sequence of a style at a depth. */
export class Colors {
  static readonly key = styleKey
  static readonly rgb = rgb
  static readonly to256 = to256
  static readonly to16 = to16
  static readonly from256 = from256
  static readonly from16 = from16
  static readonly sgr = sgr
}
