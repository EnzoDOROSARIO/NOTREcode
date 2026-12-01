import { Schema } from 'effect'
import { OrdersPacket, type OrdersRequest, PlansRefused } from './contracts.ts'

/**
 * Executor orders as data, not as a dispatch: `plans.previewOrders` answers a canonically encoded packet a person can
 * read and an integration queue can hold, and refuses a request whose ownership is not exact and disjoint.
 *
 * Nothing here starts an order, spawns an executor or touches the filesystem. Declared ownership is a plan, never an
 * enforcement: a landed order is still checked against the paths it actually changed, and a `hostHint` says nothing
 * about where an order will really run.
 */

/** A path segment no order may own: the harness's own state lives there, and it is nobody's work file. */
const reservedSegments = new Set(['.git', '.jj', '.maocode'])

/** Why a path is not a file an order may own, or null when it is an exact POSIX file path. */
const pathRefusalOf = (orderKey: string, path: string): PlansRefused | null => {
  const named = `order ${orderKey} names ${JSON.stringify(path)}`
  if (path !== path.trim())
    return new PlansRefused({
      message: `${named} with surrounding whitespace`,
      hint: 'Name the file exactly as the repository spells it, with no spaces around the path.',
    })
  if (/\p{Cc}/u.test(path))
    return new PlansRefused({
      message: `${named} with a control character`,
      hint: 'Delete the invisible character: a path is printed, compared and handed to a shell, so it carries no control codes.',
    })
  if (path.normalize('NFC') !== path)
    return new PlansRefused({
      message: `${named} in a decomposed (non-NFC) form`,
      hint: 'Write the path in Unicode NFC: a decomposed name is a different string to git and to a case-sensitive filesystem.',
    })
  if (path.startsWith('/'))
    return new PlansRefused({
      message: `${named} as an absolute path`,
      hint: 'Own paths are relative to the repository root, like `plugins/plans/src/orders.ts`: an absolute path names one machine’s disk, not the project.',
    })
  if (/^[A-Za-z]:/u.test(path) || path.includes('\\'))
    return new PlansRefused({
      message: `${named} as a Windows path`,
      hint: 'Use POSIX separators and no drive letter (`plugins/plans/src/orders.ts`): one order must mean the same file on every host it may run on.',
    })
  if (/[*?[\]{}]/u.test(path))
    return new PlansRefused({
      message: `${named} as a glob`,
      hint: 'List every file it may write: ownership is a set of exact paths, so a pattern asserts nothing a landing can check.',
    })
  if (path.endsWith('/'))
    return new PlansRefused({
      message: `${named} as a directory`,
      hint: 'Name the files inside it: a directory is not exact ownership, and an order that owns one has not said what it changes.',
    })
  const segments = path.split('/')
  if (segments.some(segment => segment === ''))
    return new PlansRefused({
      message: `${named} with an empty segment`,
      hint: 'Write one separator between each segment: `plugins/plans/src/orders.ts`.',
    })
  if (segments.some(segment => segment === '.' || segment === '..'))
    return new PlansRefused({
      message: `${named} with a traversal segment`,
      hint: 'Name the resolved file inside the repository: `.` and `..` escape the workspace the order was given.',
    })
  const reserved = segments.find(segment => reservedSegments.has(segment.toLowerCase()))
  if (reserved !== undefined)
    return new PlansRefused({
      message: `${named} inside ${reserved}, which is reserved`,
      hint: 'Leave `.git`, `.jj` and `.maocode` alone: an order writes the project, never the harness’s or the repository’s own state.',
    })
  return null
}

/** What every order of the request has to satisfy on its own: a unique key and item, and at least one file it owns. */
const identitiesRefusalOf = (request: OrdersRequest): PlansRefused | null => {
  const keys = new Set<string>()
  const items = new Map<string, string>()
  for (const order of request.orders) {
    if (keys.has(order.key))
      return new PlansRefused({
        message: `two orders share the key ${order.key}`,
        hint: 'Give every order its own `key`: it is how a refusal, a retry and a landed result name the order they are about.',
      })
    keys.add(order.key)
    const holder = items.get(order.itemId)
    if (holder !== undefined)
      return new PlansRefused({
        message: `orders ${holder} and ${order.key} both execute backlog item ${order.itemId}`,
        hint: 'Split the item, or give one order the work and the other a new item: two executors on one item duplicate the change.',
      })
    items.set(order.itemId, order.key)
    if (order.own.length === 0)
      return new PlansRefused({
        message: `order ${order.key} owns no file`,
        hint: 'Name the exact files this order may write in `own`: an order that owns nothing has nothing to do and nothing to check before landing.',
      })
  }
  return null
}

/** The order that claimed a path, and the path it claimed: what a refusal names on both sides of an overlap. */
interface Holder {
  readonly order: string
  readonly path: string
}

const overlapHint = 'Give every path one owning order: a file two executors write is a conflict the landing has to resolve by hand.'

/** Two orders on one exact path: the one overlap a batch landing cannot resolve at all. */
const sameFileRefusalOf = (held: Holder, holder: Holder) =>
  new PlansRefused({
    message:
      held.order === holder.order ? `order ${held.order} lists ${holder.path} twice` : `orders ${held.order} and ${holder.order} both own ${holder.path}`,
    hint: overlapHint,
  })

/** A path nested inside a path the request already claims, either direction: a file and the directory holding it. */
const nestedRefusalOf = (held: Holder, holder: Holder, how: 'file-of-directory' | 'directory-of-file') =>
  new PlansRefused({
    message:
      held.order === holder.order
        ? `order ${held.order} owns both ${held.path} and ${holder.path}, one inside the other`
        : `orders ${held.order} and ${holder.order} overlap: ${held.order} owns ${held.path}, ${holder.order} owns ${holder.path}`,
    hint: `${overlapHint} ${how === 'file-of-directory' ? 'Name the files inside a directory, never the directory: a directory claim covers every file another order writes.' : 'Give the inner file to the order that owns its directory, or move it out: one order may not own a file and the files inside it.'}`,
  })

/**
 * Exact, disjoint ownership: no path twice, no file inside another order's path, no directory holding another order's
 * file, and no two paths that a case-insensitive filesystem would fold into one. A shared file is the failure a batch
 * landing cannot survive, so it is refused here, before any executor starts, not discovered during integration.
 */
const ownershipRefusalOf = (request: OrdersRequest): PlansRefused | null => {
  const files = new Map<string, Holder>()
  /** Every ancestor directory of an owned file, so a later order cannot own the directory one file lives in. */
  const directories = new Map<string, Holder>()
  /** The case-folded spelling of each owned path, to catch two orders whose paths collide on a case-insensitive disk. */
  const folds = new Map<string, Holder>()
  for (const order of request.orders) {
    for (const raw of order.own) {
      const problem = pathRefusalOf(order.key, raw)
      if (problem !== null) return problem
      const path = raw.normalize('NFC')
      const holder: Holder = { order: order.key, path }
      const held = files.get(path)
      if (held !== undefined) return sameFileRefusalOf(held, holder)
      const directory = directories.get(path)
      if (directory !== undefined) return nestedRefusalOf(directory, holder, 'file-of-directory')
      const fold = path.toLowerCase()
      const folded = folds.get(fold)
      if (folded !== undefined && folded.order !== order.key && folded.path !== path)
        return new PlansRefused({
          message: `orders ${folded.order} and ${order.key} own ${folded.path} and ${path}, which differ only by case`,
          hint: 'Spell each path the way the repository does: a case-insensitive filesystem would hand one order the other’s file.',
        })
      files.set(path, holder)
      if (folded === undefined) folds.set(fold, holder)
      const segments = path.split('/')
      for (let depth = 1; depth < segments.length; depth++) {
        const ancestor = segments.slice(0, depth).join('/')
        const owner = files.get(ancestor)
        if (owner !== undefined) return nestedRefusalOf(owner, holder, 'directory-of-file')
        if (!directories.has(ancestor)) directories.set(ancestor, holder)
      }
    }
  }
  return null
}

/** Every refusal a request passes before it is previewed, in the order a planner can fix them. */
const refusalOf = (request: OrdersRequest): PlansRefused | null => identitiesRefusalOf(request) ?? ownershipRefusalOf(request)

/** The canonical JSON of a packet: one encoding, field order fixed by the Schema, so equal data is equal bytes. */
const encodeCanonical = Schema.encodeSync(Schema.toCodecJson(OrdersPacket))

/**
 * The canonical text the digest covers: the packet as the contracts encode it, with ownership already sorted and every
 * optional field resolved to null, so the same batch always digests to the same value.
 */
const canonicalTextOf = (packet: typeof OrdersPacket.Type): string => JSON.stringify(encodeCanonical(packet))

/** The canonical packet: the request with ownership sorted and every optional field resolved, ready to be digested. */
const packetOf = (request: OrdersRequest): typeof OrdersPacket.Type => ({
  version: request.version,
  title: request.title,
  landing: request.landing,
  base: request.base,
  count: request.orders.length,
  orders: request.orders.map(order => ({
    key: order.key,
    itemId: order.itemId,
    title: order.title,
    own: [...order.own].sort(),
    instructions: order.instructions,
    agent: order.agent,
    model: order.model ?? null,
    hostHint: order.hostHint ?? null,
  })),
})

/** The order rules the operation reaches: what makes ownership exact and disjoint, and the packet it becomes. */
export class PlanOrders {
  static readonly refusalOf = refusalOf
  static readonly canonicalTextOf = canonicalTextOf
  static readonly packetOf = packetOf
}
