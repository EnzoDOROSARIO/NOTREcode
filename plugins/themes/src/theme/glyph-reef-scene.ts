/**
 * Glyph Reef: DSH's dark glyph mosaic (Claude Code `theme-examples` Night Reef, vendored under
 * `../vendor/theme-examples/night-reef.ts`, Apache-2.0, Copyright Anthropic, PBC: its palette, glyphs, manta, turtle and
 * reef maps, its laps) drawn live on a canvas, the second example of NOTREcode's animated theme contract
 * (`docs/guide/animated-themes.md`). Square tiles on a 20 px grid with a glyph one shade off each; a turtle glides down
 * the right gutter and a manta ray up the left, their rims glowing teal and the turtle's heart smouldering violet,
 * plankton twinkling and drifting around them. Pure Canvas 2D: the worker draws it 60 times a second, the page draws
 * one frame of it as the still picture.
 */

/** The scene is laid out on Night Reef's 1600×1000 board, covering the canvas as `preserveAspectRatio="xMidYMid slice"`. */
const BOARD = { width: 1600, height: 1000 } as const
const CELL = 20
const GLYPHS = '$%tSX:;t$%S'
const TEAL = '#4fe6cf'
const VIOLET = '#7a6cff'
const WARM = '#e0a060'
/** One lap of each animal, in seconds (Night Reef's is 128: a glide this slow reads as a still on a 60 fps canvas). */
const LAP = 80
/** Scene time 0 opens on this moment of the laps: both animals in view, the turtle mid-stroke. */
const OPENING = 20

type Heading = 'up' | 'down' | 'left' | 'right'
interface Cell {
  readonly x: number
  readonly y: number
  readonly kind: string
}

const KINDS = new Map<string, { readonly tile: string; readonly glyph: string; readonly opacity?: number }>(
  Object.entries({
    h: { tile: '#1d7f80', glyph: '#2a9a98' },
    H: { tile: '#27958f', glyph: '#38b0a6' },
    f: { tile: '#176a70', glyph: '#22838a' },
    s: { tile: '#124a56', glyph: '#1b6270' },
    p: { tile: '#4338b0', glyph: '#5247c4' },
    q: { tile: '#5a4de0', glyph: '#6b5ff0' },
    a: { tile: '#a87645', glyph: '#bd8852' },
    r: { tile: '#3a3099', glyph: '#483eae' },
    k: { tile: '#2c2580', glyph: '#3a3296' },
    t: { tile: '#176a70', glyph: '#22838a' },
    m: { tile: '#1d6672', glyph: '#247482' },
    M: { tile: '#258291', glyph: '#2f96a4' },
    u: { tile: '#176a70', glyph: '#22838a', opacity: 0.7 },
    v: { tile: '#176a70', glyph: '#22838a', opacity: 0.45 },
    w: { tile: '#176a70', glyph: '#22838a', opacity: 0.25 },
    x: { tile: '#16305c', glyph: '#1e3c6c' },
    y: { tile: '#1c4468', glyph: '#255478' },
  }),
)

const TURTLE_BODY = `
........hHh........
........HHH........
........hHh........
.........h.........
........sss........
.......sspss.......
......sspppss......
.....sspqpapss.....
.....spprkrpps.....
.....spqkqkqps.....
.....spprkrpps.....
.....sspapqpss.....
......sspppss......
.......sspss.......
........sss........`
/** Left flippers in three sweeps back; the right ones mirror another pose, so the turtle is never its own reflection. */
const TURTLE_FLIPPERS = [
  `\n,\n,\n,\n,\n,\n,\n...fff\nfffff\nff\n,\n,\n,\n.....f\n.....ff`,
  `\n,\n,\n,\n,\n,\n,\n....ff\n..fff\nffff\nff\n,\n,\n.....f\n.....ff`,
  `\n,\n,\n,\n,\n,\n,\n.....f\n...ff\n..ff\n.ff\nff\nf\n.....f\n.....ff`,
]
const MANTA = [
  `
......m......
.....mmm.....
...mmmMmmm...
.mmmmMMMmmmm.
mmmmmMMMmmmmm
mmm.mmMmm.mmm
m....mmm....m
......m......
......t......
......t......
.....u.......
.....u.......
....v........
....w........`,
  `
......m......
.....mmm.....
..mmmmMmmmm..
mmmmmMMMmmmmm
mmmmmMMMmmmmm
.mm.mmMmm.mm.
.....mmm.....
......m......
......t......
.....t.......
.....u.......
....u........
....v........
...w.........`,
]
const CORAL = `
....................yy......
.....yy............yyyy..y..
....yyyy....y.....yyxyyyyyy.
.y.yyxyy...yyy..yyyxxyyxxyy.
yyyyxxyyy.yyxyy.yxyxxyxxxyyy
yxyxxxxyyyyxxxyyyxxxxxxxxxyx
xxxxxxxxxxxxxxxxxxxxxxxxxxxx`

const hash = (a: number, b: number) => {
  let h = (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263)) >>> 0
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

const cellsOf = (map: string): ReadonlyArray<Cell> =>
  map
    .split('\n')
    .filter(line => line.length > 0)
    .flatMap((line, y) => [...(line === ',' ? '' : line)].flatMap((kind, x) => (kind === '.' ? [] : [{ x, y, kind }])))

/** Maps are drawn heading up; this turns the cells, so the glyphs stay upright whichever way the animal swims. */
const facing = (cells: ReadonlyArray<Cell>, heading: Heading, size: number): ReadonlyArray<Cell> =>
  cells.map(cell => {
    if (heading === 'down') return { x: cell.x, y: size - 1 - cell.y, kind: cell.kind }
    if (heading === 'left') return { x: cell.y, y: cell.x, kind: cell.kind }
    if (heading === 'right') return { x: size - 1 - cell.y, y: cell.x, kind: cell.kind }
    return cell
  })

const turtleStroke = (left: number, right: number) => [
  ...cellsOf(TURTLE_FLIPPERS[left] ?? ''),
  ...cellsOf(TURTLE_FLIPPERS[right] ?? '').map(cell => ({ x: 18 - cell.x, y: cell.y, kind: cell.kind })),
]
const turtleStrokes = [turtleStroke(0, 2), turtleStroke(1, 1), turtleStroke(2, 0)]

/** Where a lap puts an animal at `time`: Night Reef's four legs, a long one, a short turn, the long one back, a short turn. */
const lapAt = (options: {
  readonly time: number
  readonly offset: number
  readonly from: number
  readonly to: number
  readonly turn: number
  readonly first: Heading
}) => {
  const phase = ((((options.time + options.offset) % LAP) + LAP) % LAP) / LAP
  const along = (start: number, end: number, at: number, length: number) => start + ((end - start) * at) / length
  const back: Heading = options.first === 'down' ? 'up' : 'down'
  const [aside, home]: readonly [Heading, Heading] = options.turn < 0 ? ['left', 'right'] : ['right', 'left']
  if (phase < 0.4375) return { x: 0, y: along(options.from, options.to, phase, 0.4375), heading: options.first }
  if (phase < 0.5) return { x: along(0, options.turn, phase - 0.4375, 0.0625), y: options.to, heading: aside }
  if (phase < 0.9375) return { x: options.turn, y: along(options.to, options.from, phase - 0.5, 0.4375), heading: back }
  return { x: along(options.turn, 0, phase - 0.9375, 0.0625), y: options.from, heading: home }
}

/** The animals at `time` seconds, in board pixels: what a frame draws, and what the scene's test reads. */
export const reefAt = (time: number) => ({
  turtle: { ...lapAt({ time, offset: 48, from: 290, to: 570, turn: -40, first: 'down' }), pose: Math.floor(time / 2.6) % 3 },
  ray: { ...lapAt({ time, offset: 18, from: 700, to: 420, turn: 40, first: 'up' }), pose: Math.floor(time / 3) % 2 },
})

/** A cheap pulse between `low` and `high` over `seconds`, shifted by `phase` (0..1). */
const pulse = (time: number, seconds: number, phase: number, low: number, high: number) =>
  low + (high - low) * (0.5 - 0.5 * Math.cos(((time / seconds + phase) % 1) * 2 * Math.PI))

/** Tiles with their glyphs, drawn once into a sprite at the frame's scale: a frame only places sprites. */
const mosaicSprite = (cells: ReadonlyArray<Cell>, scale: number) => {
  const columns = Math.max(...cells.map(cell => cell.x)) + 1
  const rows = Math.max(...cells.map(cell => cell.y)) + 1
  const canvas = new OffscreenCanvas(Math.ceil(columns * CELL * scale), Math.ceil(rows * CELL * scale))
  const context = canvas.getContext('2d')
  if (context === null) return canvas
  context.scale(scale, scale)
  context.font = '700 13px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
  context.textAlign = 'center'
  for (const cell of cells) {
    const paint = KINDS.get(cell.kind)
    if (paint === undefined) continue
    context.globalAlpha = paint.opacity ?? 1
    context.fillStyle = paint.tile
    context.fillRect(cell.x * CELL + 1, cell.y * CELL + 1, 18, 18)
    context.fillStyle = paint.glyph
    context.fillText(GLYPHS[(cell.x * 7 + cell.y * 13 + ((cell.x * cell.y) % 3) + 22) % GLYPHS.length] ?? '', cell.x * CELL + 10, cell.y * CELL + 14)
  }
  return canvas
}

const headings: ReadonlyArray<Heading> = ['up', 'down', 'left', 'right']

/** The plankton: four swarms of specks around the animals and the reef, as Night Reef seeds them. */
const specks = [
  [1330, 700, 190, 120, 48, 1],
  [1480, 880, 110, 90, 36, 2],
  [1180, 950, 150, 40, 30, 6],
  [210, 880, 210, 90, 46, 5],
].flatMap(([cx = 0, cy = 0, rx = 0, ry = 0, count = 0, seed = 0]) =>
  Array.from({ length: count }, (_, index) => ({
    x: cx + (hash(seed * 31, index) * 2 - 1) * rx,
    y: cy + (hash(seed * 37, index + 101) * 2 - 1) * ry,
    size: hash(seed, index + 7) < 0.15 ? 4 : 2,
    phase: hash(seed + 9, index),
  })),
)

/** Starts drawing on `context` (the worker's canvas, or the page's still picture); answers the frame function. */
export const glyphReef = (context: OffscreenCanvasRenderingContext2D) => {
  let prepared: { readonly key: string; readonly draw: (time: number) => void } | undefined
  const prepare = (width: number, height: number) => {
    const scale = Math.max(width / BOARD.width, height / BOARD.height)
    const left = (width - BOARD.width * scale) / 2
    const top = (height - BOARD.height * scale) / 2
    const turtleBody = new Map(headings.map(heading => [heading, mosaicSprite(facing(cellsOf(TURTLE_BODY), heading, 15), scale)]))
    const turtlePoses = new Map(headings.map(heading => [heading, turtleStrokes.map(cells => mosaicSprite(facing(cells, heading, 15), scale))]))
    const rayPoses = new Map(headings.map(heading => [heading, MANTA.map(map => mosaicSprite(facing(cellsOf(map), heading, 14), scale))]))
    const coralCells = cellsOf(CORAL)
    const coral = mosaicSprite(coralCells, scale)
    const anemones = coralCells.filter(cell => cell.y > 2 && hash(cell.x * 3 + 73, cell.y * 11 + 44) < 0.08)
    const shellRim = cellsOf(TURTLE_BODY).filter(cell => cell.kind === 's')
    const heart = cellsOf(TURTLE_BODY).filter(cell => cell.kind === 'p' || cell.kind === 'q')
    const water = context.createRadialGradient(left + 720 * scale, top + 420 * scale, 0, left + 720 * scale, top + 420 * scale, 1050 * scale)
    for (const [offset, colour] of [
      [0, '#1b2d5a'],
      [0.3, '#13224a'],
      [0.6, '#0a1430'],
      [0.85, '#060c1f'],
      [1, '#040815'],
    ] as const)
      water.addColorStop(offset, colour)
    const at = (x: number, y: number) => [left + x * scale, top + y * scale] as const
    // Night Reef places its animals on a 1600-wide board; a window shows less of it (a phone a third), and a docked sidebar
    // covers the left of what it shows. So the laps hang from the visible board's edges: the turtle in the right gutter,
    // the ray a fifth in, clear of the sidebar; a narrow window lets both half out at its edges.
    const visibleLeft = -left / scale
    const visibleWidth = width / scale
    const wide = visibleWidth >= 900
    const turtleColumn = visibleLeft + visibleWidth - (wide ? 340 : 300)
    const rayColumn = visibleLeft + (wide ? visibleWidth * 0.2 : -100)
    const coralColumn = visibleLeft + visibleWidth - 320
    const glow = (x: number, y: number, radius: number, colour: string, alpha: number) => {
      const [gx, gy] = at(x, y)
      const halo = context.createRadialGradient(gx, gy, 0, gx, gy, radius * scale)
      halo.addColorStop(0, colour)
      halo.addColorStop(1, 'transparent')
      context.globalAlpha = alpha
      context.fillStyle = halo
      context.fillRect(gx - radius * scale, gy - radius * scale, radius * 2 * scale, radius * 2 * scale)
    }
    /** Tiles of an animal lit over its mosaic: `cells` are in its upright map, turned to `heading` at board `x`, `y`. */
    const lit = (cells: ReadonlyArray<Cell>, heading: Heading, size: number, x: number, y: number, colour: string, alpha: (index: number) => number) => {
      context.fillStyle = colour
      facing(cells, heading, size).forEach((cell, index) => {
        context.globalAlpha = alpha(index)
        context.fillRect(...at(x + cell.x * CELL + 1, y + cell.y * CELL + 1), 18 * scale, 18 * scale)
      })
    }
    const place = (sprite: OffscreenCanvas | undefined, x: number, y: number) => {
      if (sprite === undefined) return
      const [px, py] = at(x, y)
      context.drawImage(sprite, px, py)
    }
    const draw = (time: number) => {
      const reef = reefAt(time + OPENING)
      context.globalAlpha = 1
      context.fillStyle = water
      context.fillRect(0, 0, width, height)
      // The faint grid the tiles sit on.
      context.globalAlpha = 0.05
      context.fillStyle = '#9db4ff'
      for (let x = 0; x <= BOARD.width; x += CELL) context.fillRect(...at(x, 0), Math.max(1, scale * 0.5), BOARD.height * scale)
      for (let y = 0; y <= BOARD.height; y += CELL) context.fillRect(...at(0, y), BOARD.width * scale, Math.max(1, scale * 0.5))
      // Plankton: each speck drifts on a slow circle and twinkles on its own clock.
      context.fillStyle = TEAL
      for (const speck of specks) {
        context.globalAlpha = pulse(time, 9, speck.phase, 0.12, 0.6)
        const drift = (time / 40 + speck.phase) * 2 * Math.PI
        const x = visibleLeft + (speck.x / BOARD.width) * visibleWidth
        context.fillRect(...at(x + Math.cos(drift) * 24, speck.y + Math.sin(drift) * 14), speck.size * scale, speck.size * scale)
      }
      // The reef band low on the right, its anemones pulsing teal and one amber tip.
      context.globalAlpha = 1
      place(coral, coralColumn, 44 * CELL)
      context.fillStyle = TEAL
      for (const cell of anemones) {
        context.globalAlpha = pulse(time, 12, hash(cell.x, cell.y), 0.1, 0.8)
        context.fillRect(...at(coralColumn + cell.x * CELL + 1, (44 + cell.y) * CELL + 1), 18 * scale, 18 * scale)
      }
      context.globalAlpha = pulse(time, 17, 0.3, 0.35, 0.9)
      context.fillStyle = WARM
      context.fillRect(...at(coralColumn + 20 * CELL + 1, 44 * CELL + 1), 18 * scale, 18 * scale)
      // The ray, low on the far left: its halo, its mosaic in one of two poses, its whole edge glowing.
      const rayX = rayColumn + reef.ray.x
      glow(rayX + 130, reef.ray.y + 140, 280, 'rgba(79, 230, 207, 0.22)', pulse(time, 9, 0.4, 0.5, 1))
      context.globalAlpha = 1
      place(rayPoses.get(reef.ray.heading)?.[reef.ray.pose], rayX, reef.ray.y)
      const rayCells = cellsOf(MANTA[reef.ray.pose] ?? '').filter(cell => cell.kind === 'm' || cell.kind === 'M')
      lit(rayCells, reef.ray.heading, 14, rayX, reef.ray.y, TEAL, index => pulse(time, 7, (index % 2) / 2, 0.05, 0.4))
      // The turtle, down the right gutter: violet and teal halos, flippers in three strokes, the rim and heart alight.
      const turtleX = turtleColumn + reef.turtle.x
      glow(turtleX + 190, reef.turtle.y + 160, 300, 'rgba(79, 230, 207, 0.24)', pulse(time, 9, 0, 0.5, 1))
      glow(turtleX + 190, reef.turtle.y + 150, 180, 'rgba(122, 108, 255, 0.2)', pulse(time, 9, 0.45, 0.5, 1))
      context.globalAlpha = 1
      place(turtlePoses.get(reef.turtle.heading)?.[reef.turtle.pose], turtleX, reef.turtle.y)
      place(turtleBody.get(reef.turtle.heading), turtleX, reef.turtle.y)
      lit(shellRim, reef.turtle.heading, 15, turtleX, reef.turtle.y, TEAL, index => pulse(time, 12, (index % 6) / 6, 0.1, 0.75))
      lit(heart, reef.turtle.heading, 15, turtleX, reef.turtle.y, VIOLET, index => pulse(time, 8, (index % 2) / 2, 0.2, 0.7))
      context.globalAlpha = 1
    }
    return { key: `${width}:${height}`, draw }
  }
  return (frame: { readonly width: number; readonly height: number; readonly time: number }) => {
    if (prepared?.key !== `${frame.width}:${frame.height}`) prepared = prepare(frame.width, frame.height)
    prepared.draw(frame.time)
  }
}
