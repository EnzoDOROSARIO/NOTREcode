import { artifactsGet, artifactsPut } from '@notrecode/artifacts/contracts'
import { isLoaded, Kernel } from '@notrecode/kernel/kernel-service'
import { sharedPanelsSeed, sharePanel } from '@notrecode/runtime-contracts/shared-panels'
import { generateNKeysBetween } from '@excalidraw/fractional-indexing'
import { Effect, Equal, Schema } from 'effect'
import { BoardDeleted, boardPanelKind, BoardStorageFailure, type BoardSummary, type Scene } from './contracts.ts'
import type { StoredBoard } from './store.ts'

/**
 * A board drawn together: its shapes, pictures and two settings are the values of one shared panel, a key each
 * (plans/work/pages-that-remember.md, "Slice 2 in detail"). A board made before keeps its drawing in its row until it is
 * opened in the panel; then it is copied once, whole, and checked against the original.
 */

const shapePrefix = 'shape:'
const filePrefix = 'file:'
const backgroundKey = 'view:background'
const gridKey = 'view:grid'

/** The `sharedPanels` getter this plugin uses, by id: its contract belongs to the `shared-panels` plugin. */
const panelsGet = 'sharedPanels.get'

/** One shape, whole, with the id of its key inside and its place in the drawing order. */
const ShapeValue = (id: string) =>
  Schema.Record(Schema.String, Schema.Json).check(
    Schema.makeFilter(shape => shape['id'] === id || `a shape stored under "${shapePrefix}${id}" has that id`),
    Schema.makeFilter(shape => typeof shape['index'] === 'string' || 'a shape has its place in the drawing order, `index`'),
  )

/** A picture's place in the file store, never its bytes. */
const FileValue = Schema.Struct({ artifact: Schema.NonEmptyString, mimeType: Schema.NonEmptyString })
type FileValue = typeof FileValue.Type

const valueOf = (key: string): Schema.Decoder<unknown> | undefined => {
  if (key.startsWith(shapePrefix)) return ShapeValue(key.slice(shapePrefix.length))
  if (key.startsWith(filePrefix)) return FileValue
  if (key === backgroundKey) return Schema.String.check(Schema.isMaxLength(64))
  if (key === gridKey) return Schema.NullOr(Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)))
  return undefined
}

/** Whose panel a board's is: its thread's when it has one, else its project's, else the installation's. */
const ownerOfBoard = (board: Pick<BoardSummary, 'thread' | 'project'>) =>
  board.thread !== null ? { thread: board.thread } : board.project !== null ? { project: board.project } : {}

const isOwner = (board: Pick<BoardSummary, 'thread' | 'project'>, named: { readonly thread?: string | undefined; readonly project?: string | undefined }) => {
  const owner: { readonly thread?: string; readonly project?: string } = ownerOfBoard(board)
  return owner.thread === named.thread && owner.project === named.project
}

const storageFailure = (message: string, hint: string) => new BoardStorageFailure({ message, hint })
const needsPanels = () =>
  storageFailure(
    'this whiteboard is drawn together, and the plugin that keeps its drawing is off',
    'turn it on with `notre plugins enable shared-panels`; the drawing is unchanged',
  )

const decodeValues = Schema.decodeUnknownEffect(
  Schema.Struct({ panels: Schema.Array(Schema.Struct({ panel: Schema.String, values: Schema.Record(Schema.String, Schema.Json) })) }),
)

/** The values of a board's panel; `{}` while nothing is stored. */
const valuesOfBoard = Effect.fn('whiteboard shared values')(function* (board: BoardSummary) {
  const kernel = yield* Kernel
  if (!(yield* isLoaded(kernel, panelsGet))) return yield* needsPanels()
  const answer = yield* kernel.invokeEncoded(panelsGet, { ...ownerOfBoard(board), kind: boardPanelKind, panel: board.id }).pipe(
    Effect.flatMap(decodeValues),
    Effect.mapError(error => storageFailure(`the drawing of this whiteboard could not be read (${error._tag})`, 'try again; the drawing is unchanged')),
  )

  return answer.panels.find(each => each.panel === board.id)?.values ?? {}
})

const orderOf = (a: Record<string, Schema.Json>, b: Record<string, Schema.Json>) => {
  const [first, second] = [String(a['index']), String(b['index'])]
  if (first !== second) return first < second ? -1 : 1
  return String(a['id']) < String(b['id']) ? -1 : 1
}

const isElement = Schema.is(Schema.Record(Schema.String, Schema.Json))
const isFile = Schema.is(FileValue)

/** The scene the panel's values make: shapes by their place in the drawing order, then by id. */
const sceneOfValues = Effect.fn('whiteboard scene of values')(function* (values: Record<string, Schema.Json>) {
  const elements: Array<Record<string, Schema.Json>> = []
  const files: Record<string, Record<string, Schema.Json>> = {}
  const pictures: Array<readonly [string, FileValue]> = []
  for (const [key, value] of Object.entries(values)) {
    if (key.startsWith(shapePrefix) && isElement(value)) elements.push(value)
    else if (key.startsWith(filePrefix) && isFile(value)) pictures.push([key.slice(filePrefix.length), value])
  }
  const kernel = yield* Kernel
  if (pictures.length > 0 && (yield* isLoaded(kernel, artifactsGet.id))) {
    for (const [id, picture] of pictures) {
      const stored = yield* Effect.option(kernel.invoke(artifactsGet, { id: picture.artifact, include: 'base64' }))
      // A picture that is not in the store any more shows as Excalidraw's placeholder, as one still on its way does.
      if (stored._tag === 'Some' && stored.value.base64 !== null)
        files[id] = { id, mimeType: picture.mimeType, dataURL: `data:${picture.mimeType};base64,${stored.value.base64}` }
    }
  }
  const background = values[backgroundKey]
  const grid = values[gridKey]
  const scene: Scene = {
    elements: elements.toSorted(orderOf),
    appState: {
      ...(typeof background === 'string' ? { viewBackgroundColor: background } : {}),
      ...(grid === null || typeof grid === 'number' ? { gridSize: grid } : {}),
    },
    files,
  }

  return scene
})

/** A board's drawing from its panel, for `whiteboard.read` and `whiteboard.export`. */
const sharedScene = (board: BoardSummary) => Effect.flatMap(valuesOfBoard(board), sceneOfValues)

/**
 * Each shape keeps its place in the drawing order. Where one has none, or the order they have is not the order of
 * the elements, every shape gets a new place in the order of the elements, which is the order Excalidraw draws.
 */
const withPlaces = (elements: ReadonlyArray<Record<string, Schema.Json>>) => {
  const places = elements.map(element => element['index'])
  const ordered = places.every((place, at) => typeof place === 'string' && (at === 0 || String(places[at - 1]) < place))
  if (ordered) return elements
  const fresh = generateNKeysBetween(null, null, elements.length)
  return elements.map((element, at) => ({ ...element, index: fresh[at] ?? null }))
}

const dataUrl = /^data:([\w.+-]+\/[\w.+-]+);base64,(.+)$/su

/** The values a board's drawing becomes: pictures go into the file store first, held for as long as the board is there. */
const valuesOfScene = Effect.fn('whiteboard values of scene')(function* (board: BoardSummary, scene: Scene) {
  const values: Array<{ readonly key: string; readonly value: Schema.Json }> = []
  for (const element of withPlaces(scene.elements)) values.push({ key: `${shapePrefix}${String(element['id'])}`, value: element })

  const kernel = yield* Kernel
  const pictures = Object.entries(scene.files)
  if (pictures.length > 0 && !(yield* isLoaded(kernel, artifactsPut.id))) {
    return yield* storageFailure(
      'this whiteboard has pictures, and the plugin that keeps files is off, so it can only be looked at',
      'turn it on with `notre plugins enable artifacts`, then open the board again',
    )
  }
  const kept = yield* Effect.forEach(
    pictures,
    ([id, file]) => {
      const found = dataUrl.exec(String(file['dataURL'] ?? ''))
      if (found === null) return Effect.succeed([])
      const mimeType = String(file['mimeType'] ?? found[1])
      return kernel
        .invoke(artifactsPut, {
          base64: found[2] ?? '',
          mediaType: mimeType,
          name: `whiteboard-${id}`,
          holder: `whiteboard:${board.id}`,
          ...(board.thread === null ? {} : { thread: board.thread }),
        })
        .pipe(
          Effect.mapError(error =>
            storageFailure(`a picture of this whiteboard could not be kept (${error.message})`, 'hint' in error ? error.hint : 'open the board again to retry'),
          ),
          Effect.map(stored => [{ key: `${filePrefix}${id}`, value: { artifact: stored.id, mimeType } }]),
        )
    },
    { concurrency: 4 },
  )
  values.push(...kept.flat())
  if (scene.appState.viewBackgroundColor !== undefined) values.push({ key: backgroundKey, value: scene.appState.viewBackgroundColor })
  if (scene.appState.gridSize !== undefined) values.push({ key: gridKey, value: scene.appState.gridSize })

  return values
})

/** What the boards store gives the copy. */
export interface Boards {
  readonly original: (
    boardId: string,
  ) => Effect.Effect<StoredBoard & { readonly scene: Scene | undefined }, BoardStorageFailure | { readonly _tag: 'BoardNotFound' }>
  readonly markCopied: (boardId: string) => Effect.Effect<BoardSummary, BoardStorageFailure | { readonly _tag: 'BoardNotFound' }>
}

const lookOnly = (reason: string) => ({ shared: false, notice: `This board opens to look at only: ${reason}` })

/**
 * `whiteboard.open`: the first time, the drawing is copied into the panel with one call and compared with the original
 * (ids, number and content). Two at once copy it once: the panel that holds values already is left alone.
 */
const openBoard = (boards: Boards) =>
  Effect.fn('whiteboard open')(function* (input: { readonly boardId: string }) {
    const found = yield* boards.original(input.boardId)
    if (found.summary.deletedAt !== null)
      return yield* new BoardDeleted({ message: 'this whiteboard is in Recently deleted', hint: 'restore it with whiteboard.restore before drawing on it' })
    const owner = ownerOfBoard(found.summary)
    if (found.copied || found.scene === undefined) return { board: found.summary, ...owner, shared: true, notice: null }

    const kernel = yield* Kernel
    if (!(yield* isLoaded(kernel, sharedPanelsSeed.id)))
      return { board: found.summary, ...owner, ...lookOnly('drawing together needs the shared-panels plugin (`notre plugins enable shared-panels`).') }

    const copy = Effect.gen(function* () {
      const values = yield* valuesOfScene(found.summary, found.scene ?? { elements: [], appState: {}, files: {} })
      yield* kernel.invoke(sharedPanelsSeed, { ...owner, kind: boardPanelKind, id: found.summary.id, values })
      const kept = yield* valuesOfBoard(found.summary)
      const same = Object.keys(kept).length === values.length && values.every(({ key, value }) => key in kept && Equal.equals(kept[key], value))

      return same
    })
    const copied = yield* Effect.result(copy)
    if (copied._tag === 'Failure') {
      const error = copied.failure
      const reason = 'message' in error ? error.message : error._tag
      return { board: found.summary, ...owner, ...lookOnly(`its drawing could not be copied to be drawn together (${reason}). Try again.`) }
    }
    if (!copied.success)
      return { board: found.summary, ...owner, ...lookOnly('the copy made to draw it together does not match the original, which stays as it was. Try again.') }

    return { board: yield* boards.markCopied(found.summary.id), ...owner, shared: true, notice: null }
  })

/**
 * The kind of panel boards are drawn together in. Its panel is closed while the board is in Recently deleted or not
 * copied yet, so nobody writes into half a copy; it stands for nothing under another owner than the board's own.
 */
const boardPanel = (stored: (boardId: string) => Effect.Effect<StoredBoard | undefined, BoardStorageFailure>) =>
  sharePanel({
    kind: boardPanelKind,
    plugin: 'whiteboard',
    writers: 'anyone',
    startsFrom: shapePrefix,
    value: valueOf,
    limits: { keys: 20_000, valueBytes: 1_000_000, totalBytes: 8_000_000 },
    resolve: ({ thread, project, id }) =>
      Effect.map(Schema.is(Schema.String.check(Schema.isUUID()))(id) ? stored(id) : Effect.undefined, board => {
        if (board === undefined || !isOwner(board.summary, { thread, project })) return undefined
        if (board.summary.deletedAt !== null) return { panel: id, closed: 'This board is in Recently deleted; restore it to draw on it.' }
        if (!board.copied) return { panel: id, closed: 'This board is being made ready to draw on together; open it again in a moment.' }
        return { panel: id }
      }),
  })

/** What the whiteboard plugin needs of a board drawn together: its drawing read back, its first open, its panel. */
export class SharedBoard {
  static readonly scene = sharedScene
  static readonly open = openBoard
  static readonly panel = boardPanel
}
