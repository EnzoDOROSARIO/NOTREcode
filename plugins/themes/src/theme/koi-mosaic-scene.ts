/**
 * Koi Mosaic drawn live: Claude Code's `theme-examples` Koi Mosaic (vendored under `../vendor/theme-examples/koi-mosaic.ts`,
 * Apache-2.0, Copyright Anthropic, PBC: its 20 px tile grid, a quiet glyph in each tile, its koi colours and lily pads)
 * re-drawn the way ASCII and mosaic animation is made in the demoscene and in play.core (ertdfgcvb): every frame each
 * tile asks what covers its centre, here three koi whose bodies are smooth curves swimming their own loops, so the fish
 * bend and glide instead of jumping a whole cell per step, and their edges fade tile by tile. Water deepens toward the
 * window's edges and stays pale under the conversation, glints twinkle and rings spread where a fish breaks the surface.
 * Pure Canvas 2D: the worker draws it 60 times a second, the page draws one frame of it as the still picture.
 */

const BOARD = { width: 1600, height: 1000 } as const
const CELL = 20
const TILE = 18
/** One lap of a koi, in seconds: slow enough to read as gliding. */
const LAP = 48
const WATER_GLYPHS = '.:~;:.'
const KOI_GLYPHS = 'o:;$t'

type KoiScheme = 'light' | 'dark'

interface Palette {
  /** Water from the calm centre to the deep edge, and the gap colour between tiles. */
  readonly shallow: string
  readonly deep: string
  readonly gap: string
  readonly glyphShallow: string
  readonly glyphDeep: string
  readonly glint: string
  readonly shadow: string
  readonly shadowAlpha: number
  readonly pad: readonly [string, string, string]
  readonly padGlyph: string
  readonly flower: readonly [string, string]
}

const palettes = {
  light: {
    shallow: '#e4f6f1',
    deep: '#5fb3ad',
    gap: '#f4fbf8',
    glyphShallow: '#bfe4db',
    glyphDeep: '#3f948f',
    glint: '#ffffff',
    shadow: '#1f5f5c',
    shadowAlpha: 0.2,
    pad: ['#2f8552', '#57b56f', '#267a50'],
    padGlyph: '#a6dcb2',
    flower: ['#f3a6c0', '#f7d36b'],
  },
  dark: {
    shallow: '#0b2a2d',
    deep: '#05171a',
    gap: '#031114',
    glyphShallow: '#163f43',
    glyphDeep: '#0c2a2e',
    glint: '#7fe0d6',
    shadow: '#000000',
    shadowAlpha: 0.45,
    pad: ['#1f5c3a', '#2f7a4a', '#1a4f33'],
    padGlyph: '#4f9a66',
    flower: ['#c9789a', '#d9b553'],
  },
} satisfies Readonly<Record<KoiScheme, Palette>>

/** A koi's colours: its body, the patches on it, and its fins. */
interface Variety {
  readonly body: string
  readonly patch: string
  readonly second: string | undefined
  readonly fin: string
  readonly ink: string
}

const varieties: ReadonlyArray<Variety> = [
  // Kohaku: white with red patches.
  { body: '#f7f2ea', patch: '#e2502e', second: undefined, fin: '#f3e8dc', ink: '#c9b9a6' },
  // Showa: black with red and white.
  { body: '#2a2a2e', patch: '#d9462b', second: '#f2ece2', fin: '#4a4a52', ink: '#5d5d66' },
  // Yamabuki ogon: gold, a paler head.
  { body: '#f0ad3a', patch: '#f8d27a', second: undefined, fin: '#f5c66a', ink: '#c98a24' },
]

const hash = (a: number, b: number) => {
  let h = (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263)) >>> 0
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

const pulse = (time: number, seconds: number, phase: number, low: number, high: number) =>
  low + (high - low) * (0.5 - 0.5 * Math.cos(((time / seconds + phase) % 1) * 2 * Math.PI))

const smoothstep = (edge0: number, edge1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)))
  return t * t * (3 - 2 * t)
}

const channels = (hex: string) => [Number.parseInt(hex.slice(1, 3), 16), Number.parseInt(hex.slice(3, 5), 16), Number.parseInt(hex.slice(5, 7), 16)] as const

/** `steps` colours from `from` to `to`, as CSS strings, so a frame never formats a colour. */
const ramp = (from: string, to: string, steps: number): ReadonlyArray<string> => {
  const [r0, g0, b0] = channels(from)
  const [r1, g1, b1] = channels(to)
  return Array.from({ length: steps }, (_, index) => {
    const t = index / (steps - 1)
    return `rgb(${Math.round(r0 + (r1 - r0) * t)}, ${Math.round(g0 + (g1 - g0) * t)}, ${Math.round(b0 + (b1 - b0) * t)})`
  })
}

/** A koi's loop around the visible pond: a wide ellipse bent by two slower harmonics, in visible-board units. */
interface Loop {
  readonly cx: number
  readonly cy: number
  readonly rx: number
  readonly ry: number
  readonly wobble: number
  readonly phase: number
  readonly direction: 1 | -1
  readonly lap: number
}

const loopAt = (loop: Loop, time: number) => {
  const u = ((time / loop.lap + loop.phase) % 1) * 2 * Math.PI * loop.direction
  return {
    x: loop.cx + loop.rx * Math.cos(u) + loop.wobble * Math.cos(2 * u + loop.phase * 5),
    y: loop.cy + loop.ry * Math.sin(u) + loop.wobble * 0.6 * Math.sin(3 * u + loop.phase * 3),
  }
}

/** Points along a koi's spine, head first, in board units. */
const SPINE = 14
/** Body length in board units and its widest half-width. */
const LENGTH = 340
const HALF_WIDTH = 40

/** The body's half-width at `s` (0 the snout, 1 the tail's root): round head, widest a third back, a slim tail. */
const bodyAt = (s: number) => {
  if (s < 0.12) return HALF_WIDTH * (0.55 + 0.45 * Math.sqrt(s / 0.12))
  if (s < 0.35) return HALF_WIDTH
  return HALF_WIDTH * (1 - 0.82 * smoothstep(0.35, 1, s))
}

/** A koi's patches in body coordinates: along (0..1), across (-1..1), radius. */
const patchesOf = (seed: number) =>
  Array.from({ length: 4 }, (_, index) => ({
    along: 0.08 + hash(seed, index) * 0.65,
    across: (hash(seed + 5, index) * 2 - 1) * 0.6,
    radius: 0.16 + hash(seed + 9, index) * 0.14,
    second: hash(seed + 13, index) < 0.4,
  }))

/** Where each koi swims at `time`: its spine, head first, in board units; what a frame draws and the test reads. */
const koiAt = (options: { readonly time: number; readonly loops: ReadonlyArray<Loop> }) =>
  options.loops.map(loop => {
    const speed = (2 * Math.PI * Math.max(loop.rx, loop.ry)) / loop.lap
    const lag = LENGTH / SPINE / Math.max(1, speed)
    return Array.from({ length: SPINE + 1 }, (_, index) => {
      const point = loopAt(loop, options.time - index * lag)
      const ahead = loopAt(loop, options.time - index * lag + 0.05)
      const heading = Math.atan2(ahead.y - point.y, ahead.x - point.x)
      // The tail sweeps side to side, more toward its end, as a koi swims.
      const s = index / SPINE
      const sway = Math.sin(options.time * 3.2 - s * 4.5 + loop.phase * 9) * 14 * s * s
      return { x: point.x - Math.sin(heading) * sway, y: point.y + Math.cos(heading) * sway }
    })
  })

/**
 * The three loops for a visible board region: wide laps crossing under the column now and then. On a wide window they
 * stay right of the first quarter, where a docked sidebar covers the pond. Their phases open the scene with one koi by
 * the top-right pad, one crossing the top and one low on the left, none under a pad.
 */
const loopsFor = (visible: { readonly left: number; readonly width: number }): ReadonlyArray<Loop> => {
  const wide = visible.width >= 900
  const at = (share: number) => visible.left + visible.width * (wide ? share : 0.5)
  const across = (wideShare: number, narrowShare: number) => visible.width * (wide ? wideShare : narrowShare)
  return [
    { cx: at(0.6), cy: 500, rx: across(0.36, 0.38), ry: 360, wobble: 60, phase: 0.9, direction: 1, lap: LAP },
    { cx: at(0.62), cy: 520, rx: across(0.3, 0.3), ry: 300, wobble: 80, phase: 0.3, direction: -1, lap: LAP * 1.2 },
    { cx: at(0.58), cy: 480, rx: across(0.38, 0.42), ry: 400, wobble: 50, phase: 0.3, direction: 1, lap: LAP * 1.45 },
  ]
}

/** A tile with a glyph, rendered once at the frame's scale: a frame only places these. */
const glyphSprite = (glyph: string, ink: string, size: number) => {
  const canvas = new OffscreenCanvas(Math.max(1, Math.ceil(size)), Math.max(1, Math.ceil(size)))
  const context = canvas.getContext('2d')
  if (context === null) return canvas
  context.font = `700 ${Math.round(size * 0.62)}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`
  context.textAlign = 'center'
  context.textBaseline = 'middle'
  context.fillStyle = ink
  context.fillText(glyph, size / 2, size / 2 + size * 0.04)
  return canvas
}

/** A pad tile's colour: 0 the leaf, 1 a vein, 2 the rim, 3 a petal, 4 the lotus's heart. */
const padTone = (tile: { readonly distance: number; readonly radius: number; readonly flower: boolean; readonly vein: boolean }) => {
  if (tile.flower && tile.distance < 0.8) return 4
  if (tile.flower && tile.distance < 1.6) return 3
  if (tile.distance > tile.radius - 0.7) return 2
  return tile.vein ? 1 : 0
}

/** A lily pad of tiles: a disc with a notch and veins, and optionally a lotus on it. */
const padCells = (radius: number, notch: number, flower: boolean) => {
  const cells: Array<{ x: number; y: number; tone: number }> = []
  for (let y = -radius; y <= radius; y += 1)
    for (let x = -radius; x <= radius; x += 1) {
      const distance = Math.hypot(x, y)
      if (distance > radius + 0.3) continue
      const angle = Math.atan2(y, x)
      if (Math.abs(((angle - notch + 3 * Math.PI) % (2 * Math.PI)) - Math.PI) < 0.32 && distance > 0.8) continue
      cells.push({ x, y, tone: padTone({ distance, radius, flower, vein: Math.abs(Math.sin(angle * 4)) < 0.22 && distance > 1.2 }) })
    }
  return cells
}

/** Starts drawing on `context` in `scheme`; answers the frame function. */
const draw = (context: OffscreenCanvasRenderingContext2D, scheme: KoiScheme) => {
  const palette = palettes[scheme]
  let prepared: { readonly key: string; readonly draw: (time: number) => void } | undefined
  const prepare = (width: number, height: number) => {
    const scale = Math.max(width / BOARD.width, height / BOARD.height)
    const left = (width - BOARD.width * scale) / 2
    const top = (height - BOARD.height * scale) / 2
    const visible = { left: -left / scale, width: width / scale }
    const centre = visible.left + visible.width / 2
    const columns = Math.ceil(BOARD.width / CELL)
    const rows = Math.ceil(BOARD.height / CELL)
    const tile = TILE * scale
    const cellX = (column: number) => left + (column * CELL + 1) * scale
    const cellY = (row: number) => top + (row * CELL + 1) * scale
    const water = ramp(palette.shallow, palette.deep, 24)
    const waterInk = ramp(palette.glyphShallow, palette.glyphDeep, 6)
    /** Calm under the conversation, deeper toward the edges and the bottom, a little uneven like set tiles. */
    const depthAt = (column: number, row: number) => {
      const x = (column * CELL + CELL / 2 - centre) / (visible.width / 2)
      const y = (row * CELL + CELL / 2 - 470) / 520
      return Math.min(1, Math.max(0, smoothstep(0.25, 1.15, Math.hypot(x * 0.95, y * 0.8)) + (hash(column, row) - 0.5) * 0.08))
    }
    // The still water: every tile and its glyph, drawn once per size.
    const pond = new OffscreenCanvas(width, height)
    const still = pond.getContext('2d')
    if (still !== null) {
      still.fillStyle = palette.gap
      still.fillRect(0, 0, width, height)
      const inks = waterInk.map(ink => [...WATER_GLYPHS].map(glyph => glyphSprite(glyph, ink, tile)))
      for (let row = 0; row < rows; row += 1)
        for (let column = 0; column < columns; column += 1) {
          const depth = depthAt(column, row)
          still.fillStyle = water[Math.round(depth * (water.length - 1))] ?? palette.shallow
          still.fillRect(cellX(column), cellY(row), tile, tile)
          if (hash(column + 31, row + 17) < 0.65) continue
          const sprite = inks[Math.round(depth * (inks.length - 1))]?.[Math.floor(hash(column, row + 3) * WATER_GLYPHS.length)]
          if (sprite === undefined) continue
          still.globalAlpha = 0.45
          still.drawImage(sprite, cellX(column), cellY(row))
          still.globalAlpha = 1
        }
    }
    // Lily pads, over the koi: placed from the visible pond's edges so a docked sidebar or a phone still shows them.
    const padTones = [palette.pad[0], palette.pad[1], palette.pad[2], palette.flower[0], palette.flower[1]]
    const padInk = glyphSprite('o', palette.padGlyph, tile)
    // A phone shows a third of the board: smaller pads, in its corners, so the hero in the middle stays on open water.
    const narrow = visible.width < 900
    const pads = (
      narrow
        ? [
            { x: visible.left + visible.width - 70, y: 120, radius: 3, notch: 2.4, flower: true },
            { x: visible.left + 60, y: 900, radius: 3, notch: -0.6, flower: false },
          ]
        : [
            { x: visible.left + visible.width - 190, y: 170, radius: 5, notch: 2.4, flower: true },
            { x: visible.left + visible.width * 0.3, y: 840, radius: 5, notch: -0.6, flower: false },
            { x: visible.left + visible.width - 120, y: 760, radius: 4, notch: 1.2, flower: false },
            { x: visible.left + visible.width * 0.45, y: 90, radius: 3, notch: 0.4, flower: false },
          ]
    ).map(pad => {
      const cells = padCells(pad.radius, pad.notch, pad.flower)
      const size = (pad.radius * 2 + 1) * CELL * scale
      const sprite = new OffscreenCanvas(Math.ceil(size), Math.ceil(size))
      const drawn = sprite.getContext('2d')
      if (drawn !== null)
        for (const cell of cells) {
          drawn.fillStyle = padTones[cell.tone] ?? palette.pad[0]
          const x = ((cell.x + pad.radius) * CELL + 1) * scale
          const y = ((cell.y + pad.radius) * CELL + 1) * scale
          drawn.fillRect(x, y, tile, tile)
          if (cell.tone === 0 && hash(cell.x + 50, cell.y + 70) < 0.35) {
            drawn.globalAlpha = 0.45
            drawn.drawImage(padInk, x, y)
            drawn.globalAlpha = 1
          }
        }
      return { sprite, column: Math.round(pad.x / CELL) - pad.radius, row: Math.round(pad.y / CELL) - pad.radius, sway: hash(pad.radius, pad.notch * 10) }
    })
    const loops = loopsFor(visible)
    const patches = varieties.map((_, index) => patchesOf(index * 17 + 3))
    const fishInks = varieties.map(variety => [...KOI_GLYPHS].map(glyph => glyphSprite(glyph, variety.ink, tile)))
    // Glints: tiles that catch the light now and then.
    const glints = Array.from({ length: 90 }, (_, index) => ({
      column: Math.floor(hash(index, 7) * columns),
      row: Math.floor(hash(index, 11) * rows),
      phase: hash(index, 13),
      period: 5 + hash(index, 17) * 6,
    }))
    // Per-frame scratch: a koi's covered tiles, reused every frame.
    const covered = new Float32Array(4 * 1200)
    const draw = (time: number) => {
      context.globalAlpha = 1
      context.drawImage(pond, 0, 0)
      context.fillStyle = palette.glint
      for (const glint of glints) {
        const alpha = pulse(time, glint.period, glint.phase, -0.35, scheme === 'light' ? 0.75 : 0.45)
        if (alpha <= 0) continue
        context.globalAlpha = alpha
        context.fillRect(cellX(glint.column), cellY(glint.row), tile, tile)
      }
      const spines = koiAt({ time, loops })
      spines.forEach((spine, fish) => {
        const variety = varieties[fish]
        if (variety === undefined) return
        let count = 0
        let minX = Number.POSITIVE_INFINITY
        let minY = Number.POSITIVE_INFINITY
        let maxX = Number.NEGATIVE_INFINITY
        let maxY = Number.NEGATIVE_INFINITY
        for (const point of spine) {
          minX = Math.min(minX, point.x)
          maxX = Math.max(maxX, point.x)
          minY = Math.min(minY, point.y)
          maxY = Math.max(maxY, point.y)
        }
        const reach = HALF_WIDTH * 2
        const fromColumn = Math.max(0, Math.floor((minX - reach) / CELL))
        const toColumn = Math.min(columns - 1, Math.ceil((maxX + reach) / CELL))
        const fromRow = Math.max(0, Math.floor((minY - reach) / CELL))
        const toRow = Math.min(rows - 1, Math.ceil((maxY + reach) / CELL))
        for (let row = fromRow; row <= toRow; row += 1)
          for (let column = fromColumn; column <= toColumn; column += 1) {
            const px = column * CELL + CELL / 2
            const py = row * CELL + CELL / 2
            // The nearest point of the spine: how far along the body, how far off it, and on which side.
            let best = Number.POSITIVE_INFINITY
            let along = 0
            let side = 0
            for (let index = 0; index < SPINE; index += 1) {
              const a = spine[index]
              const b = spine[index + 1]
              if (a === undefined || b === undefined) continue
              const dx = b.x - a.x
              const dy = b.y - a.y
              const length = dx * dx + dy * dy
              const t = length === 0 ? 0 : Math.min(1, Math.max(0, ((px - a.x) * dx + (py - a.y) * dy) / length))
              const ox = px - (a.x + dx * t)
              const oy = py - (a.y + dy * t)
              const distance = ox * ox + oy * oy
              if (distance < best) {
                best = distance
                along = (index + t) / SPINE
                side = dx * oy - dy * ox
              }
            }
            const distance = Math.sqrt(best)
            const half = bodyAt(along)
            // Body, then the tail fan past 0.82 and the pectoral fins a quarter back, fading tile by tile at the edge.
            const body = Math.min(1, Math.max(0, (half - distance) / CELL + 0.5))
            const tail = along > 0.8 ? Math.min(1, Math.max(0, (HALF_WIDTH * 1.25 * smoothstep(0.8, 1, along) - distance) / CELL + 0.5)) * 0.8 : 0
            const fin =
              along > 0.18 && along < 0.34
                ? Math.min(1, Math.max(0, (half + HALF_WIDTH * 0.85 * Math.sin(((along - 0.18) / 0.16) * Math.PI) - distance) / CELL + 0.5)) * 0.5
                : 0
            const cover = Math.max(body, tail, fin)
            if (cover <= 0.02 || count >= 1200) continue
            covered[count * 4] = column
            covered[count * 4 + 1] = row
            covered[count * 4 + 2] = cover
            covered[count * 4 + 3] = body >= tail && body >= fin ? (patchAt(patches[fish] ?? [], along, distance / half, side) ?? 0) : 3
            count += 1
          }
        // Its shadow on the pond floor first, a tile down and right, then the koi.
        context.fillStyle = palette.shadow
        for (let index = 0; index < count; index += 1) {
          context.globalAlpha = (covered[index * 4 + 2] ?? 0) * palette.shadowAlpha
          context.fillRect(cellX((covered[index * 4] ?? 0) + 1), cellY((covered[index * 4 + 1] ?? 0) + 1), tile, tile)
        }
        const inks = fishInks[fish] ?? []
        // By tile paint: the body, a patch, the variety's second colour, a fin.
        const paints = [variety.body, variety.patch, variety.second ?? variety.patch, variety.fin]
        for (let index = 0; index < count; index += 1) {
          const column = covered[index * 4] ?? 0
          const row = covered[index * 4 + 1] ?? 0
          const cover = covered[index * 4 + 2] ?? 0
          const paint = covered[index * 4 + 3] ?? 0
          context.globalAlpha = cover
          context.fillStyle = paints[paint] ?? variety.body
          context.fillRect(cellX(column), cellY(row), tile, tile)
          const sprite = inks[(column * 7 + row * 13) % inks.length]
          if (sprite === undefined || paint === 3) continue
          context.globalAlpha = cover * 0.35
          context.drawImage(sprite, cellX(column), cellY(row))
        }
      })
      // Rings where a koi breaks the surface, spreading and fading every few seconds.
      context.fillStyle = palette.glint
      for (let ring = 0; ring < 2; ring += 1) {
        const period = 7 + ring * 3
        const age = ((time + ring * 4) % period) / period
        const loop = loops[ring]
        if (loop === undefined || age > 0.6) continue
        const birth = loopAt(loop, time - age * period)
        const radius = 30 + age * 220
        const alpha = (1 - age / 0.6) * (scheme === 'light' ? 0.55 : 0.35)
        const fromColumn = Math.max(0, Math.floor((birth.x - radius - CELL) / CELL))
        const toColumn = Math.min(columns - 1, Math.ceil((birth.x + radius + CELL) / CELL))
        const fromRow = Math.max(0, Math.floor((birth.y - radius - CELL) / CELL))
        const toRow = Math.min(rows - 1, Math.ceil((birth.y + radius + CELL) / CELL))
        for (let row = fromRow; row <= toRow; row += 1)
          for (let column = fromColumn; column <= toColumn; column += 1) {
            const off = Math.abs(Math.hypot(column * CELL + CELL / 2 - birth.x, row * CELL + CELL / 2 - birth.y) - radius)
            if (off > CELL * 0.7) continue
            context.globalAlpha = alpha * (1 - off / (CELL * 0.7))
            context.fillRect(cellX(column), cellY(row), tile, tile)
          }
      }
      context.globalAlpha = 1
      for (const pad of pads) {
        // A pad drifts a tile's width at most, slowly: the koi glide under it.
        const drift = Math.round(Math.sin(time / 9 + pad.sway * 6))
        context.drawImage(pad.sprite, left + (pad.column + drift) * CELL * scale, top + pad.row * CELL * scale)
      }
    }
    return { key: `${width}:${height}`, draw }
  }
  return (frame: { readonly width: number; readonly height: number; readonly time: number }) => {
    if (prepared?.key !== `${frame.width}:${frame.height}`) prepared = prepare(frame.width, frame.height)
    prepared.draw(frame.time)
  }
}

/** Which colour a body tile takes: 0 the body, 1 a patch, 2 the variety's second colour. */
const patchAt = (patches: ReturnType<typeof patchesOf>, along: number, across: number, side: number) => {
  const signed = side < 0 ? -across : across
  for (const patch of patches) {
    const da = (along - patch.along) / patch.radius
    const dc = (signed - patch.across) / (patch.radius * 3.2)
    if (da * da + dc * dc < 1) return patch.second ? 2 : 1
  }
  return 0
}

/** Koi Mosaic's scene: `draw` starts drawing a scheme on a context; `koiAt` and `loopsFor` place the koi. */
export class KoiMosaic {
  static readonly draw = draw
  static readonly koiAt = koiAt
  static readonly loopsFor = loopsFor
}
