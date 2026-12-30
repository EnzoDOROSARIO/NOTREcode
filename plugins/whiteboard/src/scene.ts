import { Effect, Random } from 'effect'
import type { BoxShape, Scene, Shape } from './contracts.ts'
import { textsByteLimit } from './contracts.ts'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'

/**
 * Scene helpers. `sceneTexts` and `liveElementCount` are ported from `@dshfiles/whiteboard` `src/model.ts` (MIT); the
 * shape builder is new: upstream queued Excalidraw skeletons for the browser to convert, here the server writes the
 * elements itself so an agent's drawing is complete before anyone opens the board.
 */

type Element = Scene['elements'][number]

const field = (element: Element, key: string): Element[string] | undefined => element[key]
const numberOf = (element: Element, key: string): number => {
  const value = field(element, key)
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}
const isLive = (element: Element): boolean => field(element, 'isDeleted') !== true

/** Text an agent can read without walking element JSON: live `text` elements' `text`, else their `originalText`. */
const sceneTexts = (elements: Scene['elements']): ReadonlyArray<string> => {
  const texts: Array<string> = []
  let bytes = 0
  for (const element of elements) {
    if (field(element, 'type') !== 'text' || !isLive(element)) continue
    const raw = field(element, 'text')
    const text = typeof raw === 'string' ? raw : field(element, 'originalText')
    if (typeof text !== 'string' || text.trim() === '') continue
    bytes += new TextEncoder().encode(text).byteLength
    if (bytes > textsByteLimit) break
    texts.push(text)
  }
  return texts
}

/** Live (not deleted) elements: Excalidraw keeps deleted ones as tombstones for reconciliation. */
const liveElementCount = (elements: Scene['elements']): number => elements.filter(isLive).length

interface Box {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** An element's extent; a connector's comes from its points, which may run left of or above its origin. */
const extentOf = (element: Element): Box => {
  const x = numberOf(element, 'x')
  const y = numberOf(element, 'y')
  const points = field(element, 'points')
  if (!Array.isArray(points) || points.length === 0) return { x, y, width: Math.abs(numberOf(element, 'width')), height: Math.abs(numberOf(element, 'height')) }
  const xs = points.map(point => (Array.isArray(point) && typeof point[0] === 'number' ? point[0] : 0))
  const ys = points.map(point => (Array.isArray(point) && typeof point[1] === 'number' ? point[1] : 0))
  return { x: x + Math.min(...xs), y: y + Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) }
}

const boundsOf = (elements: Scene['elements']): Box | undefined => {
  const boxes = elements.filter(isLive).map(extentOf)
  if (boxes.length === 0) return undefined
  const left = Math.min(...boxes.map(box => box.x))
  const top = Math.min(...boxes.map(box => box.y))
  const right = Math.max(...boxes.map(box => box.x + box.width))
  const bottom = Math.max(...boxes.map(box => box.y + box.height))
  return { x: left, y: top, width: right - left, height: bottom - top }
}

const fontSizeDefault = 20
const lineHeight = 1.25
/** Excalifont, Excalidraw 0.18's default hand-drawn family. */
const fontFamily = 5
const boxDefault = { width: 180, height: 80 }
const gap = 100

/** No text measurement on the server: an average glyph is about 0.55 em wide; the editor re-measures on open. */
const measureText = (text: string, fontSize: number) => {
  const lines = text.split('\n')
  return { width: Math.max(...lines.map(line => line.length)) * fontSize * 0.55, height: lines.length * fontSize * lineHeight }
}

const base = Effect.fnUntraced(function* (input: {
  readonly id: string
  readonly type: string
  readonly box: Box
  readonly strokeColor: string | undefined
  readonly backgroundColor: string | undefined
  readonly now: number
}) {
  return {
    id: input.id,
    type: input.type,
    x: input.box.x,
    y: input.box.y,
    width: input.box.width,
    height: input.box.height,
    angle: 0,
    strokeColor: input.strokeColor ?? '#1e1e1e',
    backgroundColor: input.backgroundColor ?? 'transparent',
    fillStyle: 'solid',
    strokeWidth: 2,
    strokeStyle: 'solid',
    roughness: 1,
    opacity: 100,
    groupIds: [],
    frameId: null,
    roundness: input.type === 'rectangle' ? { type: 3 } : input.type === 'diamond' ? { type: 2 } : null,
    seed: yield* Random.nextIntBetween(1, 2 ** 31),
    version: 1,
    versionNonce: yield* Random.nextIntBetween(1, 2 ** 31),
    isDeleted: false,
    boundElements: null,
    updated: input.now,
    link: null,
    locked: false,
  } satisfies Record<string, Element[string]>
})

const textElement = Effect.fnUntraced(function* (input: {
  readonly id: string
  readonly text: string
  readonly at: { readonly x: number; readonly y: number }
  readonly fontSize: number
  readonly containerId: string | null
  readonly strokeColor: string | undefined
  readonly now: number
}) {
  const size = measureText(input.text, input.fontSize)
  const centred = input.containerId !== null
  const box = centred ? { x: input.at.x - size.width / 2, y: input.at.y - size.height / 2, ...size } : { ...input.at, ...size }
  return {
    ...(yield* base({ id: input.id, type: 'text', box, strokeColor: input.strokeColor, backgroundColor: undefined, now: input.now })),
    text: input.text,
    originalText: input.text,
    fontSize: input.fontSize,
    fontFamily,
    textAlign: centred ? 'center' : 'left',
    verticalAlign: centred ? 'middle' : 'top',
    containerId: input.containerId,
    autoResize: true,
    lineHeight,
  }
})

const isBox = (shape: Shape): shape is typeof BoxShape.Type => shape.kind === 'rectangle' || shape.kind === 'ellipse' || shape.kind === 'diamond'

const centreOf = (box: Box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 })

/** Where the segment from a shape's centre towards `toward` leaves its outline, so an arrow starts at the edge. */
const edgePoint = (element: Element, toward: { readonly x: number; readonly y: number }) => {
  const box = boxOf(element)
  const centre = centreOf(box)
  const dx = toward.x - centre.x
  const dy = toward.y - centre.y
  if (dx === 0 && dy === 0) return centre
  const rx = Math.abs(dx) / (box.width / 2)
  const ry = Math.abs(dy) / (box.height / 2)
  const type = field(element, 'type')
  const reach = type === 'diamond' ? rx + ry : type === 'ellipse' ? Math.hypot(rx, ry) : Math.max(rx, ry)
  const scale = Math.min(1 / reach, 1)
  return { x: centre.x + dx * scale, y: centre.y + dy * scale }
}

const boxOf = (element: Element): Box => ({
  x: numberOf(element, 'x'),
  y: numberOf(element, 'y'),
  width: numberOf(element, 'width'),
  height: numberOf(element, 'height'),
})

/**
 * The elements `shapes` adds to `existing`, and the existing elements a connector now binds to (with their
 * `boundElements` updated), in the order Excalidraw expects: a container before its label.
 */
const drawShapes = Effect.fnUntraced(function* (input: { readonly existing: Scene['elements']; readonly shapes: ReadonlyArray<Shape>; readonly now: number }) {
  const byId = new Map<string, Element>()
  for (const element of input.existing) {
    const id = field(element, 'id')
    if (typeof id === 'string' && isLive(element)) byId.set(id, element)
  }
  const replaced = new Map<string, Element>()
  const added: Array<Element> = []
  const ids: Array<string> = []
  const bounds = boundsOf(input.existing)
  let cursor = { x: bounds?.x ?? 0, y: bounds === undefined ? 0 : bounds.y + bounds.height + gap }

  const mint = (requested: string | undefined) => {
    if (requested !== undefined && byId.has(requested)) return { _tag: 'DuplicateId' as const, id: requested }
    return requested ?? WallClock.randomId()
  }
  const bindTo = (targetId: string, connectorId: string, type: 'arrow' | 'text') => {
    const target = replaced.get(targetId) ?? byId.get(targetId)
    if (target === undefined) return
    const bound = field(target, 'boundElements')
    const next = { ...target, boundElements: [...(Array.isArray(bound) ? bound : []), { id: connectorId, type }] }
    byId.set(targetId, next)
    const index = added.findIndex(element => field(element, 'id') === targetId)
    if (index === -1) replaced.set(targetId, next)
    else added[index] = next
  }

  // Sequential on purpose: each shape's position and bindings depend on the shapes before it.
  // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop
  for (const shape of input.shapes) {
    const id = mint(shape.id)
    if (typeof id !== 'string') return yield* Effect.fail(id)
    ids.push(id)
    if (shape.kind === 'text') {
      const fontSize = shape.fontSize ?? fontSizeDefault
      const at = { x: shape.x ?? cursor.x, y: shape.y ?? cursor.y }
      const element = yield* textElement({ id, text: shape.text, at, fontSize, containerId: null, strokeColor: shape.strokeColor, now: input.now })
      if (shape.x === undefined) cursor = { ...cursor, x: cursor.x + numberOf(element, 'width') + gap }
      added.push(element)
      byId.set(id, element)
      continue
    }
    if (shape.kind === 'arrow' || shape.kind === 'line') {
      const resolve = (endpoint: typeof shape.from) => {
        if (typeof endpoint !== 'string') return { point: endpoint, element: undefined }
        const element = byId.get(endpoint)
        return element === undefined ? undefined : { point: centreOf(boxOf(element)), element }
      }
      const start = resolve(shape.from)
      const end = resolve(shape.to)
      if (start === undefined) return yield* Effect.fail({ _tag: 'UnknownEndpoint' as const, id: String(shape.from) })
      if (end === undefined) return yield* Effect.fail({ _tag: 'UnknownEndpoint' as const, id: String(shape.to) })
      const from = start.element === undefined ? start.point : edgePoint(start.element, end.point)
      const to = end.element === undefined ? end.point : edgePoint(end.element, start.point)
      const binding = (element: Element | undefined) =>
        shape.kind === 'arrow' && element !== undefined ? { elementId: String(field(element, 'id')), focus: 0, gap: 4 } : null
      const box = { x: from.x, y: from.y, width: Math.abs(to.x - from.x), height: Math.abs(to.y - from.y) }
      const connector = {
        ...(yield* base({ id, type: shape.kind, box, strokeColor: shape.strokeColor, backgroundColor: shape.backgroundColor, now: input.now })),
        roundness: { type: 2 },
        points: [
          [0, 0],
          [to.x - from.x, to.y - from.y],
        ],
        lastCommittedPoint: null,
        startBinding: binding(start.element),
        endBinding: binding(end.element),
        startArrowhead: null,
        endArrowhead: shape.kind === 'arrow' ? 'arrow' : null,
        elbowed: false,
      }
      added.push(connector)
      byId.set(id, connector)
      if (shape.kind === 'arrow') {
        if (start.element !== undefined) bindTo(String(field(start.element, 'id')), id, 'arrow')
        if (end.element !== undefined) bindTo(String(field(end.element, 'id')), id, 'arrow')
      }
      if (shape.text !== undefined && shape.text !== '') {
        const labelId = WallClock.randomId()
        const mid = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 }
        added.push(
          yield* textElement({ id: labelId, text: shape.text, at: mid, fontSize: 16, containerId: id, strokeColor: shape.strokeColor, now: input.now }),
        )
        bindTo(id, labelId, 'text')
      }
      continue
    }
    if (!isBox(shape)) continue
    const box = {
      x: shape.x ?? cursor.x,
      y: shape.y ?? cursor.y,
      width: shape.width ?? boxDefault.width,
      height: shape.height ?? boxDefault.height,
    }
    if (shape.x === undefined) cursor = { ...cursor, x: box.x + box.width + gap }
    const element = yield* base({ id, type: shape.kind, box, strokeColor: shape.strokeColor, backgroundColor: shape.backgroundColor, now: input.now })
    added.push(element)
    byId.set(id, element)
    if (shape.text !== undefined && shape.text !== '') {
      const labelId = WallClock.randomId()
      added.push(
        yield* textElement({
          id: labelId,
          text: shape.text,
          at: centreOf(box),
          fontSize: fontSizeDefault,
          containerId: id,
          strokeColor: shape.strokeColor,
          now: input.now,
        }),
      )
      bindTo(id, labelId, 'text')
    }
  }

  const elements = [...input.existing.map(element => replaced.get(String(field(element, 'id'))) ?? element), ...added]
  return { elements, ids }
})

/** The scene helpers the store and the exporter share. */
/**
 * `existing` with the shapes `given` names changed, whole, the others of `given` added after them, and the shapes
 * `removed` names marked removed, as Excalidraw marks them. A removed id that is not on the board fails.
 */
const changeShapes = (existing: Scene['elements'], given: Scene['elements'], removed: ReadonlyArray<string>) => {
  const known = new Set(existing.map(element => String(field(element, 'id'))))
  const missing = removed.find(id => !known.has(id))
  if (missing !== undefined) return Effect.fail({ _tag: 'UnknownShape' as const, id: missing })
  const changed = new Map(given.map(element => [String(field(element, 'id')), element]))
  const gone = new Set(removed)
  const kept = existing.map(element => {
    const id = String(field(element, 'id'))
    const next = changed.get(id) ?? element
    return gone.has(id) ? { ...next, isDeleted: true } : next
  })
  const added = given.filter(element => !known.has(String(field(element, 'id'))))

  return Effect.succeed([...kept, ...added])
}

export class SceneModel {
  static readonly isLive = isLive
  static readonly texts = sceneTexts
  static readonly liveCount = liveElementCount
  static readonly bounds = boundsOf
  static readonly draw = drawShapes
  static readonly change = changeShapes
}
