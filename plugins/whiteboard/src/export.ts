import { Effect } from 'effect'
import { Base64 } from 'effect/encoding'
import { BoardExportUnavailable, type Scene } from './contracts.ts'
import { SceneModel } from './scene.ts'

/**
 * Server-side rendering of a scene, so an agent or the CLI gets an image without a browser. Excalidraw's own
 * `exportToSvg` needs the DOM; this draws the same geometry with clean strokes (no rough.js hand-drawn look), text in
 * the system sans-serif and embedded images, which is what a review or a PR description needs.
 */

type Element = Scene['elements'][number]
type Point = readonly [number, number]

const padding = 20

const escapeXml = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;')

const num = (element: Element, key: string) => {
  const value = element[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}
const str = (element: Element, key: string, fallback: string) => {
  const value = element[key]
  return typeof value === 'string' ? value : fallback
}
const points = (element: Element): ReadonlyArray<Point> => {
  const value = element['points']
  if (!Array.isArray(value)) return []
  return value.flatMap(point => (Array.isArray(point) && typeof point[0] === 'number' && typeof point[1] === 'number' ? [[point[0], point[1]] as const] : []))
}

const paint = (element: Element) => {
  const fill = str(element, 'backgroundColor', 'transparent')
  const dash = str(element, 'strokeStyle', 'solid')
  return [
    `stroke="${escapeXml(str(element, 'strokeColor', '#1e1e1e'))}"`,
    `stroke-width="${String(num(element, 'strokeWidth') || 2)}"`,
    `fill="${fill === 'transparent' ? 'none' : escapeXml(fill)}"`,
    `opacity="${String((element['opacity'] === undefined ? 100 : num(element, 'opacity')) / 100)}"`,
    dash === 'dashed' ? 'stroke-dasharray="8 6"' : dash === 'dotted' ? 'stroke-dasharray="2 6"' : '',
    'stroke-linecap="round" stroke-linejoin="round"',
  ]
    .filter(part => part !== '')
    .join(' ')
}

/** Two 20 px barbs at `tip`, opening back towards `from`. */
const arrowhead = (from: Point | undefined, tip: Point | undefined) => {
  if (from === undefined || tip === undefined) return undefined
  const angle = Math.atan2(tip[1] - from[1], tip[0] - from[0])
  const barb = (side: number) => [tip[0] - 20 * Math.cos(angle + side), tip[1] - 20 * Math.sin(angle + side)].join(',')
  return `${barb(0.45)} ${tip.join(',')} ${barb(-0.45)}`
}

const shapeSvg = (element: Element, files: Scene['files'], background: string, connectors: ReadonlySet<string>): string => {
  const x = num(element, 'x')
  const y = num(element, 'y')
  const width = num(element, 'width')
  const height = num(element, 'height')
  const angle = num(element, 'angle')
  const rotate = angle === 0 ? '' : ` transform="rotate(${String((angle * 180) / Math.PI)} ${String(x + width / 2)} ${String(y + height / 2)})"`
  switch (element['type']) {
    case 'rectangle': {
      const radius = element['roundness'] === null || element['roundness'] === undefined ? 0 : Math.min(width, height) * 0.15
      return `<rect x="${String(x)}" y="${String(y)}" width="${String(width)}" height="${String(height)}" rx="${String(radius)}" ${paint(element)}${rotate}/>`
    }
    case 'ellipse':
      return `<ellipse cx="${String(x + width / 2)}" cy="${String(y + height / 2)}" rx="${String(width / 2)}" ry="${String(height / 2)}" ${paint(element)}${rotate}/>`
    case 'diamond': {
      const corners = [
        [x + width / 2, y],
        [x + width, y + height / 2],
        [x + width / 2, y + height],
        [x, y + height / 2],
      ]
      return `<polygon points="${corners.map(corner => corner.join(',')).join(' ')}" ${paint(element)}${rotate}/>`
    }
    case 'arrow':
    case 'line':
    case 'freedraw': {
      const absolute = points(element).map(([px, py]) => [x + px, y + py] as const)
      const stroke = paint({ ...element, backgroundColor: 'transparent' })
      const line = `<polyline points="${absolute.map(point => point.join(',')).join(' ')}" ${stroke}${rotate}/>`
      if (element['type'] !== 'arrow') return line
      const heads = [
        element['endArrowhead'] === null ? undefined : arrowhead(absolute.at(-2), absolute.at(-1)),
        typeof element['startArrowhead'] === 'string' ? arrowhead(absolute[1], absolute[0]) : undefined,
      ].flatMap(head => (head === undefined ? [] : [`<polyline points="${head}" ${stroke}${rotate}/>`]))
      return [line, ...heads].join('')
    }
    case 'text': {
      const fontSize = num(element, 'fontSize') || 20
      const lineHeight = (num(element, 'lineHeight') || 1.25) * fontSize
      const align = str(element, 'textAlign', 'left')
      const anchor = align === 'center' ? 'middle' : align === 'right' ? 'end' : 'start'
      const textX = align === 'center' ? x + width / 2 : align === 'right' ? x + width : x
      const lines = str(element, 'text', '').split('\n')
      const spans = lines
        .map((line, index) => `<tspan x="${String(textX)}" y="${String(y + fontSize + index * lineHeight)}">${escapeXml(line)}</tspan>`)
        .join('')
      // A connector's label sits on its line: a halo in the page colour keeps it readable.
      const halo = connectors.has(str(element, 'containerId', '')) ? ` stroke="${escapeXml(background)}" stroke-width="6" paint-order="stroke"` : ''
      return `<text font-family="Helvetica, Arial, sans-serif" font-size="${String(fontSize)}" text-anchor="${anchor}" fill="${escapeXml(str(element, 'strokeColor', '#1e1e1e'))}"${halo}${rotate}>${spans}</text>`
    }
    case 'image': {
      const file = files[str(element, 'fileId', '')]
      const dataURL = file?.['dataURL']
      if (typeof dataURL !== 'string' || !dataURL.startsWith('data:image/')) return ''
      return `<image x="${String(x)}" y="${String(y)}" width="${String(width)}" height="${String(height)}" href="${escapeXml(dataURL)}"${rotate}/>`
    }
    default:
      return ''
  }
}

/** The scene as one standalone SVG document, cropped to the drawing plus a margin. */
export const renderSvg = (scene: Scene) => {
  const box = SceneModel.bounds(scene.elements) ?? { x: 0, y: 0, width: 0, height: 0 }
  const width = Math.ceil(box.width + padding * 2)
  const height = Math.ceil(box.height + padding * 2)
  const background = scene.appState.viewBackgroundColor ?? '#ffffff'
  const connectors = new Set(scene.elements.flatMap(element => (element['type'] === 'arrow' || element['type'] === 'line' ? [str(element, 'id', '')] : [])))
  const body = scene.elements
    .filter(SceneModel.isLive)
    .map(element => shapeSvg(element, scene.files, background, connectors))
    .filter(part => part !== '')
    .join('\n')
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${String(width)}" height="${String(height)}" viewBox="${String(box.x - padding)} ${String(box.y - padding)} ${String(width)} ${String(height)}">`,
    `<rect x="${String(box.x - padding)}" y="${String(box.y - padding)}" width="${String(width)}" height="${String(height)}" fill="${escapeXml(background)}"/>`,
    body,
    '</svg>',
  ].join('\n')
  return { svg, width, height }
}

const unavailable = (detail: string) =>
  new BoardExportUnavailable({
    message: `PNG rendering is not available on this server (${detail})`,
    hint: 'export with format svg instead, or run notrecode where the sharp image library installs (macOS, Linux)',
  })

/** PNG through the server's image library (`loadSharp`: libvips + librsvg), loaded on the first PNG export. */
export const renderPng = Effect.fn('whiteboard png render')(function* (input: { readonly svg: string; readonly scale: number }) {
  // The artifacts image module loads with the first PNG export, so the whiteboard entry does not carry artifacts' runtime.
  const image = yield* Effect.promise(() => import('@notrecode/artifacts/image'))
  const sharp = yield* image.loadSharp.pipe(Effect.mapError(error => unavailable(error.detail)))
  const bytes = yield* Effect.tryPromise({
    try: () =>
      sharp(new TextEncoder().encode(input.svg), { density: 72 * input.scale })
        .png()
        .toBuffer({ resolveWithObject: true }),
    catch: cause => unavailable(String(cause)),
  })
  yield* Effect.annotateCurrentSpan({ 'whiteboard.png.bytes': bytes.data.byteLength })

  return { data: Base64.encode(bytes.data), width: bytes.info.width, height: bytes.info.height }
})
