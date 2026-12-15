/**
 * Opt-in smoke for plans/17 AT1: does a live vision model read an attached image? It spends one account's tokens, so it
 * never runs under vitest: set NOTRECODE_SMOKE_ARTIFACTS=1 and a real ANTHROPIC_API_KEY, then
 * `node plugins/artifacts/test/smoke.ts`.
 *
 * The chart is drawn here and titled with a random word, so an answer that names the title read the pixels: the word
 * appears nowhere in the prompt. No dependency draws it — the PNG is written from bytes with a stored (uncompressed)
 * deflate stream, which is a valid PNG and needs no zlib.
 */
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { withInvocation } from '@notrecode/kernel/invocation'
import { anthropicProvider, modelsInvoke } from '@notrecode/models'
import { Config, Console, Effect, Stream } from 'effect'
import { Base64 } from 'effect/encoding'
import { artifactsPut } from '../src/contracts.ts'
import { alice, artifactsKernel, scratch } from './harness.ts'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'

/** One 5×7 glyph per capital letter: enough for a chart title, drawn by hand so nothing has to be installed. */
const glyphs = new Map<string, ReadonlyArray<string>>([
  ['A', ['.###.', '#...#', '#...#', '#####', '#...#', '#...#', '#...#']],
  ['B', ['####.', '#...#', '#...#', '####.', '#...#', '#...#', '####.']],
  ['C', ['.####', '#....', '#....', '#....', '#....', '#....', '.####']],
  ['D', ['####.', '#...#', '#...#', '#...#', '#...#', '#...#', '####.']],
  ['E', ['#####', '#....', '#....', '####.', '#....', '#....', '#####']],
  ['F', ['#####', '#....', '#....', '####.', '#....', '#....', '#....']],
  ['G', ['.###.', '#...#', '#....', '#.###', '#...#', '#...#', '.###.']],
  ['H', ['#...#', '#...#', '#...#', '#####', '#...#', '#...#', '#...#']],
  ['I', ['#####', '..#..', '..#..', '..#..', '..#..', '..#..', '#####']],
  ['J', ['..###', '...#.', '...#.', '...#.', '...#.', '#..#.', '.##..']],
  ['K', ['#...#', '#..#.', '#.#..', '##...', '#.#..', '#..#.', '#...#']],
  ['L', ['#....', '#....', '#....', '#....', '#....', '#....', '#####']],
  ['M', ['#...#', '##.##', '#.#.#', '#...#', '#...#', '#...#', '#...#']],
  ['N', ['#...#', '##..#', '#.#.#', '#..##', '#...#', '#...#', '#...#']],
  ['O', ['.###.', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.']],
  ['P', ['####.', '#...#', '#...#', '####.', '#....', '#....', '#....']],
  ['Q', ['.###.', '#...#', '#...#', '#...#', '#.#.#', '#..#.', '.##.#']],
  ['R', ['####.', '#...#', '#...#', '####.', '#.#..', '#..#.', '#...#']],
  ['S', ['.####', '#....', '#....', '.###.', '....#', '....#', '####.']],
  ['T', ['#####', '..#..', '..#..', '..#..', '..#..', '..#..', '..#..']],
  ['U', ['#...#', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.']],
  ['V', ['#...#', '#...#', '#...#', '#...#', '#...#', '.#.#.', '..#..']],
  ['W', ['#...#', '#...#', '#...#', '#...#', '#.#.#', '##.##', '#...#']],
  ['X', ['#...#', '#...#', '.#.#.', '..#..', '.#.#.', '#...#', '#...#']],
  ['Y', ['#...#', '#...#', '.#.#.', '..#..', '..#..', '..#..', '..#..']],
  ['Z', ['#####', '....#', '...#.', '..#..', '.#...', '#....', '#####']],
])

/** Chart titles the smoke picks from: real words a person would title a chart with. */
const titles = ['LANTERN', 'OTTER', 'MAPLE', 'COMET', 'HARBOUR', 'FALCON', 'TUNDRA', 'SAFFRON'] as const

const scale = 12
const margin = 32
const titleRows = 7
/** The bars under the title: fixed heights, so the chart reads as a chart and only the title is random. */
const barHeights = [0.35, 0.62, 0.48, 0.9, 0.55, 0.74] as const

const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index
  for (let bit = 0; bit < 8; bit++) value = (value & 1) === 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
  return value >>> 0
})

const crc32 = (bytes: ReadonlyArray<number>) => {
  let value = 0xffffffff
  for (const byte of bytes) value = crcTable[(value ^ byte) & 0xff]! ^ (value >>> 8)
  return (value ^ 0xffffffff) >>> 0
}

const adler32 = (bytes: ReadonlyArray<number>) => {
  let low = 1
  let high = 0
  for (const byte of bytes) {
    low = (low + byte) % 65521
    high = (high + low) % 65521
  }
  return ((high << 16) | low) >>> 0
}

const bigEndian = (value: number) => [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]

/** One PNG chunk: its length, its type and data, then the CRC of both. */
const chunk = (type: string, data: ReadonlyArray<number>) => {
  const body = [...[...type].map(character => character.charCodeAt(0)), ...data]
  return [...bigEndian(data.length), ...body, ...bigEndian(crc32(body))]
}

/** A zlib stream of stored (uncompressed) deflate blocks: what a PNG reader accepts without a compressor. */
const zlibStored = (raw: ReadonlyArray<number>) => {
  const out: Array<number> = [0x78, 0x01]
  for (let at = 0; at < raw.length; at += 65535) {
    const size = Math.min(65535, raw.length - at)
    out.push(at + size >= raw.length ? 1 : 0, size & 0xff, (size >>> 8) & 0xff, ~size & 0xff, (~size >>> 8) & 0xff)
    for (let index = 0; index < size; index++) out.push(raw[at + index]!)
  }
  return [...out, ...bigEndian(adler32(raw))]
}

interface Canvas {
  readonly width: number
  readonly height: number
  readonly pixels: Uint8Array
}

const blank = (width: number, height: number): Canvas => {
  const pixels = new Uint8Array(width * height * 3).fill(255)
  return { width, height, pixels }
}

const paint = (canvas: Canvas, x: number, y: number, rgb: ReadonlyArray<number>) => {
  if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) return
  const at = (y * canvas.width + x) * 3
  canvas.pixels[at] = rgb[0] ?? 0
  canvas.pixels[at + 1] = rgb[1] ?? 0
  canvas.pixels[at + 2] = rgb[2] ?? 0
}

const fill = (canvas: Canvas, left: number, top: number, width: number, height: number, rgb: ReadonlyArray<number>) => {
  for (let y = top; y < top + height; y++) for (let x = left; x < left + width; x++) paint(canvas, x, y, rgb)
}

/** Draws `text` at `left`/`top`, each glyph cell `scale` pixels: the title of the chart. */
const text = (canvas: Canvas, left: number, top: number, value: string) => {
  for (const [index, character] of [...value].entries()) {
    const rows = glyphs.get(character)
    if (rows === undefined) continue
    for (const [row, line] of rows.entries())
      for (const [column, dot] of [...line].entries())
        if (dot === '#') fill(canvas, left + index * scale * 6 + column * scale, top + row * scale, scale, scale, [24, 24, 27])
  }
}

const pngOf = (canvas: Canvas) => {
  const rows: Array<number> = []
  for (let y = 0; y < canvas.height; y++) {
    rows.push(0)
    rows.push(...canvas.pixels.subarray(y * canvas.width * 3, (y + 1) * canvas.width * 3))
  }
  const header = [...bigEndian(canvas.width), ...bigEndian(canvas.height), 8, 2, 0, 0, 0]
  return Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...chunk('IHDR', header), ...chunk('IDAT', zlibStored(rows)), ...chunk('IEND', [])])
}

/** A bar chart whose title is `title`: the title as block letters over the bars, both in one PNG. */
const chartOf = (title: string) => {
  const plotHeight = 220
  const width = margin * 2 + title.length * scale * 6
  const height = margin * 2 + titleRows * scale + 24 + plotHeight
  const canvas = blank(width, height)
  text(canvas, margin, margin, title)
  const plotTop = margin + titleRows * scale + 24
  const plotWidth = width - margin * 2
  const barWidth = Math.floor(plotWidth / (barHeights.length * 1.6))
  for (const [index, share] of barHeights.entries()) {
    const barHeight = Math.round(plotHeight * share)
    fill(canvas, margin + Math.round(index * barWidth * 1.6), plotTop + plotHeight - barHeight, barWidth, barHeight, [59, 130, 246])
  }
  // The baseline, so the image reads as a chart and not as floating blocks.
  fill(canvas, margin, plotTop + plotHeight, plotWidth, 3, [82, 82, 91])
  return pngOf(canvas)
}

/** The model this smoke spends, and the cheapest of that provider. */
const model = 'anthropic/claude-haiku-4-5'
const settings = { accounts: [{ id: 'smoke', provider: 'anthropic', apiKey: 'secret:ANTHROPIC_API_KEY' }] }

const program = Effect.gen(function* () {
  const directory = yield* scratch
  const kernel = yield* artifactsKernel({ scratch: directory, models: settings, providers: [anthropicProvider()] })
  const title = titles[Math.floor(WallClock.randomFloat() * titles.length)] ?? 'LANTERN'
  const image = yield* kernel.invoke(artifactsPut, { base64: Base64.encode(chartOf(title)), name: 'revenue.png' })
  const parts = yield* kernel
    .stream(modelsInvoke, {
      model,
      maxOutputTokens: 100,
      messages: [
        {
          role: 'user',
          content: 'What is the title printed at the top of the attached chart? Answer with the title only.',
          attachments: [{ _tag: 'Ref', uri: image.uri, mediaType: image.mediaType, name: 'revenue.png' }],
        },
      ],
    })
    .pipe(Stream.runCollect)
  const answer = parts.flatMap(part => (part._tag === 'TextDelta' ? [part.delta] : [])).join('')
  const namesWord = answer.toUpperCase().includes(title)
  yield* Console.log(JSON.stringify({ artifact: image.uri, mediaType: image.mediaType, bytes: image.size, title, answer: answer.trim(), namesWord }, null, 2))
  if (!namesWord)
    return yield* Effect.die(new Error(`the model did not name ${title}: the image was ${image.size} bytes and reached the provider, so read the answer above`))
})

Effect.gen(function* () {
  if ((yield* Config.String('NOTRECODE_SMOKE_ARTIFACTS').pipe(Config.withDefault(''))) !== '1')
    return yield* Console.log(
      'Skipped: set NOTRECODE_SMOKE_ARTIFACTS=1 to ask a real vision model for the title of a drawn chart (it spends ANTHROPIC_API_KEY tokens).',
    )
  yield* program.pipe(withInvocation(alice), Effect.scoped)
}).pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
