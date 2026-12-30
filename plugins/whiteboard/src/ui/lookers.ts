import type { PanelPlace } from '@notrecode/runtime-contracts/shared-panel-feed'
import type { Looking } from '@notrecode/web-plugin/shared-panel'

/** Stroke and fill of a cursor, by person: their tabs and devices share one, and every screen draws the same. */
const tones: ReadonlyArray<{ readonly stroke: string; readonly background: string }> = [
  { stroke: '#c92a2a', background: '#ffe3e3' },
  { stroke: '#1971c2', background: '#d0ebff' },
  { stroke: '#2f9e44', background: '#d3f9d8' },
  { stroke: '#e8590c', background: '#ffe8cc' },
  { stroke: '#6741d9', background: '#e5dbff' },
  { stroke: '#0c8599', background: '#c5f6fa' },
  { stroke: '#c2255c', background: '#ffdeeb' },
  { stroke: '#5c940d', background: '#e9fac8' },
]

const grey = { stroke: '#495057', background: '#e9ecef' }

const limit = 1e9
const bounded = (value: number) => Math.max(-limit, Math.min(limit, value))

/** What Excalidraw draws for another view: its pointer, what it selected, its name and colour. */
export interface Collaborator {
  readonly pointer?: { readonly x: number; readonly y: number; readonly tool: 'pointer' }
  readonly selectedElementIds?: Readonly<Record<string, true>>
  readonly username: string
  readonly color: { readonly stroke: string; readonly background: string }
  readonly id: string
  readonly socketId: string
}

/** What of Excalidraw's state says where a person is; the editor may leave any of it out. */
export interface EditorView {
  readonly scrollX?: number
  readonly scrollY?: number
  readonly zoom?: { readonly value: number }
  readonly width?: number
  readonly height?: number
  readonly selectedElementIds?: Readonly<Record<string, boolean>>
}

/** How the board draws who else looks at it, and where they are. */
export class Lookers {
  static readonly toneOf = (person: string) => {
    let hash = 0
    for (const char of person) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) % 2_147_483_647
    return tones[hash % tones.length] ?? grey
  }

  /** Somebody with no name the server could read still has a cursor. */
  static readonly nameless = 'Somebody'

  static readonly collaboratorsOf = (people: ReadonlyArray<Looking>): ReadonlyMap<string, Collaborator> =>
    new Map(
      people.map(each => {
        const point = each.at?.point
        const selection = each.at?.selection
        const collaborator: Collaborator = {
          ...(point === undefined ? {} : { pointer: { x: point.x, y: point.y, tool: 'pointer' as const } }),
          ...(selection === undefined ? {} : { selectedElementIds: Object.fromEntries(selection.map(id => [id, true as const])) }),
          username: each.name ?? Lookers.nameless,
          color: Lookers.toneOf(each.person),
          id: each.person,
          socketId: each.session,
        }
        return [each.session, collaborator] as const
      }),
    )

  /** Where this person is on the board, in the board's coordinates, so a phone and a desktop agree. */
  static readonly placeOf = (state: EditorView, pointer: { readonly x: number; readonly y: number } | undefined): PanelPlace => {
    const zoom = (state.zoom?.value ?? 1) > 0 ? (state.zoom?.value ?? 1) : 1
    const selected = state.selectedElementIds ?? {}
    const selection = Object.keys(selected)
      .filter(id => selected[id] === true)
      .slice(0, 100)
    const { width = 0, height = 0 } = state
    return {
      ...(pointer === undefined ? {} : { point: { x: bounded(pointer.x), y: bounded(pointer.y) } }),
      ...(width > 0 && height > 0
        ? { view: { x: bounded(0 - (state.scrollX ?? 0)), y: bounded(0 - (state.scrollY ?? 0)), width: bounded(width / zoom), height: bounded(height / zoom) } }
        : {}),
      ...(selection.length === 0 ? {} : { selection }),
    }
  }

  /**
   * The view of `participant` to follow on this board when the page follows them: the newest that says where it is, else
   * their newest; `undefined` while they are not on it.
   */
  static readonly viewOf = (people: ReadonlyArray<Looking>, participant: string): Looking | undefined => {
    const theirs = people.filter(each => each.participant === participant)
    return theirs.findLast(each => each.at?.view !== undefined) ?? theirs.at(-1)
  }

  /**
   * What following a view shows: the part of the board it sees, `wait` while it has not told one yet, `gone` once it left
   * or hid where it is, which ends following.
   */
  static readonly followedView = (people: ReadonlyArray<Looking>, session: string) => {
    const found = people.find(each => each.session === session)
    if (found === undefined) return { _tag: 'Gone' } as const
    const view = found.at?.view
    return view === undefined ? ({ _tag: 'Wait' } as const) : ({ _tag: 'View', view } as const)
  }
}
