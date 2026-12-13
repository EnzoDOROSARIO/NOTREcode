#!/usr/bin/env node
/**
 * One reviewed executor order, handed between the planner's packet and the product's own operations.
 *
 * `dispatch` proves the inputs a planner recorded are still the inputs on disk — the exact commit and landing bookmark,
 * a clean workspace sitting on the packet's base — and prints the one `backlog.start` input an operator passes on. Given
 * the operator's own `--worker <id> --account <id>` it prints that same input carrying the binding in `execution`
 * instead of a top-level model, so a bound start needs no hand-edited JSON; without them it prints the local preview.
 * `review` reads the workspace's real JJ changed-path inventory against the planned base (deletions, both paths of a
 * rename and uncommitted changes included), refuses any path the order does not own, and prints a verdict.
 *
 * `legacy-receipt` is the one-way bridge for a host whose deploy key is read-only and whose work a legacy lander must
 * import: it runs the same ownership review, then requires a clean empty working-copy child over a nonempty, linear
 * attempt and an exact operator-supplied branch from the canary lane, and prints the five-field receipt one owner-side
 * import consumes. Registering the tip, fetching it, pushing that branch and verifying the writer's ref stay the
 * operator's, on the designated writer: this tool emits data and never runs a push, edits a queue or reads a credential.
 *
 * It runs only read-only JJ argv, starts no model and pushes nothing: claiming, the thread, the workspace, the run and
 * the review gate stay `backlog.start`'s, the landing stays `integrations.enqueue`'s. A `hostHint` is a hint and never
 * proof of placement: the attempt's run records where it really ran (`ranOn`), and this tool never forwards the hint as
 * `backlog.start.host`, which would only bill a slot for a turn that may run elsewhere.
 *
 * Usage: node tooling/fleet-lead/order-handoff.ts <packet-file> <order-key> <workspace> <dispatch|review|legacy-receipt [branch]>
 * Exit codes: 1 unexpected, 2 usage, 3 the packet is not the preview's, 4 the hand-off is refused.
 */
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Cause, Console, Effect, Exit, FileSystem, Layer, Option, Schema, Stdio, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Digest } from 'effect/crypto'
import { backlogStart } from '../../plugins/backlog/src/contracts.ts'

/** Where a named landing bookmark or a full commit id would sit: the packet's base is always a full 40-hex commit. */
const HexCommit = Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/u))

/** The packet's landing is a bookmark name, not a revision expression: it is what `backlog.start.base` carries. */
const LandingName = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/u))

/**
 * The one canary lane a legacy hand-off may name: this batch's per-order branches. A literal prefix, never a `gm*` glob
 * — an out-of-lane name is refused rather than matched by shape, and `main` is not a lane at all.
 */
const canaryLanePrefix = 'gm12-4-'

const CanaryBranch = Schema.String.check(Schema.isPattern(/^gm12-4-[a-z0-9]+(?:-[a-z0-9]+)*$/u), Schema.isMaxLength(160))

/** One order as `plans.previewOrders` encodes it: every field present, so a digest covers the same bytes everywhere. */
const HandoffOrder = Schema.Struct({
  key: Schema.String,
  itemId: Schema.String,
  title: Schema.String,
  own: Schema.Array(Schema.String),
  instructions: Schema.String,
  agent: Schema.String,
  model: Schema.NullOr(Schema.String),
  hostHint: Schema.NullOr(Schema.String),
})
type HandoffOrder = typeof HandoffOrder.Type

/**
 * The canonical packet `plans.previewOrders` printed, digest included: the boundary a caller decodes a packet file with,
 * so a test checks the same contract the tool enforces rather than a copy of it.
 */
export const HandoffPacket = Schema.Struct({
  version: Schema.Literal(1),
  title: Schema.String,
  landing: LandingName,
  base: HexCommit,
  count: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  orders: Schema.Array(HandoffOrder),
  digest: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u)),
})
type HandoffPacket = typeof HandoffPacket.Type

/**
 * What this tool may print on stdout: one `backlog.start` input, decoded here before the operator sees it. The contract
 * is the operation's own (`plugins/backlog`), never a copy of it, so a field the operation gains or refuses cannot drift
 * past the preview.
 */
export const BacklogStartInput = backlogStart.input
type BacklogStartInput = typeof BacklogStartInput.Type

/**
 * One explicit binding the operator typed: the fleet worker whose CLI profile holds the account, and the account
 * itself. Both or neither — half a binding is not a binding, and a `hostHint` never fills either half.
 */
interface Binding {
  readonly workerId: string
  readonly account: string
}

/**
 * What `legacy-receipt` prints, and all it prints: the data one owner-side import consumes. `base` and `tip` are full
 * commit ids — never bookmark names — so the writer compares the whole SHA it fetched, `digest` names the packet the
 * attempt was judged against, and `branch` is the exact canary lane the operator named, so no model output ever picks a
 * publication destination.
 */
export const LegacyReceipt = Schema.Struct({
  orderKey: Schema.String,
  digest: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u)),
  base: HexCommit,
  tip: HexCommit,
  branch: CanaryBranch,
})
type LegacyReceipt = typeof LegacyReceipt.Type

class HandoffRefused extends Schema.TaggedError<HandoffRefused>()('HandoffRefused', {
  code: Schema.Int,
  message: Schema.String,
  hint: Schema.String,
}) {}

const packetRefused = (message: string, hint: string) => new HandoffRefused({ code: 3, message, hint })
const refused = (message: string, hint: string) => new HandoffRefused({ code: 4, message, hint })

/**
 * The changed files an order may have: 64 owned paths at most, doubled when every one is a rename, so an inventory past
 * this bound cannot be one order's work. Truncating it instead would judge a file it never read.
 */
const maxInventoryLines = 256

/** One changed path: the status JJ printed, and the path. A rename or copy keeps the path it came from. */
interface ChangedPath {
  readonly status: string
  readonly path: string
  readonly from: string | null
}

interface Inventory {
  readonly changes: ReadonlyArray<ChangedPath>
  /** Paths in JJ's order that do not parse as one file: an inventory nobody can read exactly is refused, never guessed. */
  readonly uncertain: ReadonlyArray<string>
}

/** The two sides of a rename or copy line, in each shape JJ prints: `{a => b}`, `dir/{a => b}`, `a => b`. */
const renameOf = (rest: string): { readonly from: string; readonly to: string } | null => {
  const brace = rest.indexOf('{')
  if (brace >= 0) {
    const close = rest.indexOf('}', brace)
    if (close < 0) return null
    const parts = rest.slice(brace + 1, close).split(' => ')
    if (parts.length !== 2) return null
    const prefix = rest.slice(0, brace)
    const suffix = rest.slice(close + 1)
    const [from = '', to = ''] = parts
    if (from === '' || to === '') return null
    return { from: `${prefix}${from}`, to: `${prefix}${to}${suffix}` }
  }
  const parts = rest.split(' => ')
  if (parts.length !== 2) return null
  const [from = '', to = ''] = parts
  return from === '' || to === '' ? null : { from, to }
}

/**
 * `jj diff --summary` as changed paths. A line starts with one status letter (`M` modified, `A` added, `D` deleted, `R`
 * renamed, `C` copied) and a space; anything else is uncertain rather than a file, and a quoted path is refused too: JJ
 * quotes what it cannot print verbatim, and a quote is not a path this tool can compare to an exact owned one.
 */
const inventoryOf = (summary: string): Inventory => {
  const changes: Array<ChangedPath> = []
  const uncertain: Array<string> = []
  for (const line of summary.split('\n')) {
    if (line.trim() === '') continue
    const status = line.slice(0, 1)
    const rest = line.slice(2)
    if (!['M', 'A', 'D', 'R', 'C'].includes(status) || line.slice(1, 2) !== ' ') {
      uncertain.push(line)
      continue
    }
    if (rest.startsWith('"') || rest === '') {
      uncertain.push(line)
      continue
    }
    if (status === 'R' || status === 'C') {
      const rename = renameOf(rest)
      if (rename === null) {
        uncertain.push(line)
        continue
      }
      changes.push({ status, path: rename.to, from: rename.from })
      continue
    }
    changes.push({ status, path: rest, from: null })
  }
  return { changes, uncertain }
}

/** Every path the inventory names, both sides of a rename, so one unowned side is enough to refuse the order. */
const pathsOf = (inventory: Inventory): ReadonlyArray<string> =>
  inventory.changes.flatMap(change => (change.from === null ? [change.path] : [change.from, change.path]))

interface JjAnswer {
  readonly stdout: string
  readonly stderr: string
  readonly exitCode: number
}

/** One read-only JJ call: `--no-pager` and no color, stdin closed, so a prompt can never wait on this tool. */
const runJj = Effect.fn('jj read')(function* (argv: ReadonlyArray<string>, cwd: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const child = yield* spawner.spawn(ChildProcess.make('jj', ['--no-pager', '--color', 'never', ...argv], { cwd, stdin: 'ignore', extendEnv: true }))
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
        { concurrency: 'unbounded' },
      )

      return { stdout, stderr, exitCode: Number(exitCode) } satisfies JjAnswer
    }),
  )
})

/**
 * A read whose answer an unrecorded edit cannot change: a bookmark, a fixed revision, or `@`'s ancestry. It skips the
 * snapshot, so reviewing a packet writes nothing to the repository. The reads that must see an agent's edits
 * (`workingCopyOf`, the diffs, `conflicts() & ::@`) keep jj's snapshot.
 */
const runJjRead = (argv: ReadonlyArray<string>, cwd: string) => runJj(['--ignore-working-copy', ...argv], cwd)

const encoder = new TextEncoder()

/** The bytes `plans.previewOrders` digests: the packet's fields, in the contracts' order, digest left out. */
const canonicalTextOf = (packet: HandoffPacket): string =>
  JSON.stringify({
    version: packet.version,
    title: packet.title,
    landing: packet.landing,
    base: packet.base,
    count: packet.count,
    orders: packet.orders.map(order => ({
      key: order.key,
      itemId: order.itemId,
      title: order.title,
      own: order.own,
      instructions: order.instructions,
      agent: order.agent,
      model: order.model,
      hostHint: order.hostHint,
    })),
  })

/** The packet a file holds, after proving it is the one the preview produced: its digest covers every field it names. */
const readPacket = Effect.fn('packet read')(function* (file: string) {
  const fs = yield* FileSystem.FileSystem
  const text = yield* fs
    .readFileString(file)
    .pipe(
      Effect.catchTag('PlatformError', cause =>
        Effect.fail(packetRefused(`No packet at ${file}: ${cause.message}`, 'Write the packet `plans.previewOrders` returned, unchanged, and pass its path.')),
      ),
    )
  const packet = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(HandoffPacket))(text).pipe(
    Effect.mapError(error =>
      packetRefused(
        `The packet at ${file} is not a preview packet: ${error.message}`,
        'Print it with `notre plans preview-orders … --json` and pass that file unchanged.',
      ),
    ),
  )
  if (packet.count !== packet.orders.length)
    return yield* packetRefused(
      `The packet at ${file} counts ${packet.count} orders but carries ${packet.orders.length}`,
      'Re-print the batch with `notre plans preview-orders`: a packet whose count and orders disagree is not the preview’s.',
    )
  const digest = yield* Digest.Digest
  const computed = yield* digest.digestHex(Digest.sha256, encoder.encode(canonicalTextOf(packet)))
  if (computed !== packet.digest)
    return yield* packetRefused(
      `The packet at ${file} does not match its digest: expected ${computed}, found ${packet.digest}`,
      'Re-print the batch with `notre plans preview-orders` and hand over that file: a hand-edited packet is not the preview’s.',
    )

  return packet
})

/** The order the operator named, or a refusal naming the keys the packet carries. */
const orderOf = Effect.fn('order select')(function* (packet: HandoffPacket, key: string) {
  const order = packet.orders.find(entry => entry.key === key)
  if (order === undefined)
    return yield* packetRefused(
      `The packet has no order keyed ${JSON.stringify(key)}`,
      `Name one of: ${packet.orders.map(entry => entry.key).join(', ')}. Keys are exact; the packet keeps the planner’s order.`,
    )

  return order
})

/** One JJ answer or the refusal that names the recovery: a failed read is never mistaken for "nothing changed". */
const answerOf = (answer: JjAnswer, what: string, hint: string) =>
  answer.exitCode === 0
    ? Effect.succeed(answer.stdout.trim())
    : Effect.fail(refused(`${what}: ${answer.stderr.trim() || `jj exited ${answer.exitCode}`}`, hint))

const workspaceRoot = Effect.fn('workspace root')(function* (workspace: string) {
  const answer = yield* runJj(['root'], workspace)
  return yield* answerOf(
    answer,
    `${workspace} is not a JJ workspace`,
    'Pass the directory of a JJ workspace (a clone or a thread workspace), or create one with `notre workspaces create`.',
  )
})

/** The commit a local bookmark points at, or the empty string when the workspace carries no such bookmark. */
const bookmarkTip = Effect.fn('bookmark tip')(function* (workspace: string, bookmark: string) {
  const answer = yield* runJjRead(['log', '--no-graph', '-r', `bookmarks(exact:${JSON.stringify(bookmark)})`, '-T', 'commit_id'], workspace)
  if (answer.exitCode !== 0)
    return yield* Effect.fail(
      refused(
        `The workspace cannot resolve the landing bookmark ${bookmark}: ${answer.stderr.trim()}`,
        'Create the landing bookmark on the packet base before dispatching.',
      ),
    )

  return answer.stdout.trim()
})

/** The working copy's commit and how many parents it has, as JJ prints them. */
const workingCopyOf = Effect.fn('working copy read')(function* (workspace: string) {
  const answer = yield* runJj(['log', '--no-graph', '-r', '@', '-T', 'commit_id ++ "\\n" ++ parents.len()'], workspace)
  const [commit = '', parents = ''] = (yield* answerOf(
    answer,
    `Cannot read the working copy of ${workspace}`,
    'Repair the workspace with `jj workspace update-stale`, then run the hand-off again.',
  )).split('\n')

  return { commit, parentCount: Number(parents) }
})

const parentIdsOf = Effect.fn('working copy parents')(function* (workspace: string) {
  const answer = yield* runJjRead(['log', '--no-graph', '-r', 'parents(@)', '-T', 'commit_id ++ "\\n"'], workspace)

  return (yield* answerOf(
    answer,
    `Cannot read the parents of ${workspace}`,
    'Repair the workspace with `jj workspace update-stale`, then run the hand-off again.',
  ))
    .split('\n')
    .filter(line => line !== '')
})

const conflictedCommits = Effect.fn('workspace conflicts')(function* (workspace: string) {
  // Only the attempt's own ancestry counts: another workspace's conflicted head in the same repo proves nothing here.
  const answer = yield* runJj(['log', '--no-graph', '-r', 'conflicts() & ::@', '-T', 'commit_id ++ "\\n"'], workspace)

  return (yield* answerOf(answer, `Cannot read the conflicts of ${workspace}`, 'Resolve the workspace’s conflicts, then run the hand-off again.'))
    .split('\n')
    .filter(line => line !== '')
})

/** The fields every dispatch preview carries, before the model: the shape a local and a bound start share. */
interface LocalStart {
  readonly id: string
  readonly agent: string
  readonly project: string
  readonly base: string
  readonly instructions: string
  readonly wait: boolean
}

/**
 * The one input a dispatch prints. A local preview puts the packet's model beside the start; a bound one puts it inside
 * `execution`, which the contract makes exclusive with a top-level `model` and `host`. Built by assignment rather than a
 * conditional spread: an absent model is an omission the Schema names, not an empty object.
 */
const previewOf = (input: { readonly start: LocalStart; readonly order: HandoffOrder; readonly binding: Binding | null }) => {
  const model = input.order.model
  if (input.binding === null) return model === null ? input.start : { ...input.start, model }
  if (model === null) return { ...input.start, execution: input.binding }
  return { ...input.start, execution: { ...input.binding, model } }
}

/**
 * Dispatch: the packet's exact commit is the landing bookmark's tip, the workspace sits on that commit with nothing
 * changed yet, and the one input is printed — a local preview, or the operator's own binding once `--worker` and
 * `--account` name both halves. A moved bookmark, an extra path or a deleted file refuse here, before anything is
 * claimed, so a stale order costs a message instead of an executor turn.
 */
const dispatch = Effect.fn('order dispatch')(function* (input: {
  readonly packet: HandoffPacket
  readonly order: HandoffOrder
  readonly workspace: string
  readonly binding: Binding | null
}) {
  const root = yield* workspaceRoot(input.workspace)
  const tip = yield* bookmarkTip(root, input.packet.landing)
  if (tip === '')
    return yield* refused(
      `The workspace ${root} has no landing bookmark ${input.packet.landing}`,
      `Create it on the packet base first: \`jj bookmark create ${input.packet.landing} -r ${input.packet.base} -R ${root}\`.`,
    )
  if (tip !== input.packet.base)
    return yield* refused(
      `The landing bookmark ${input.packet.landing} is at ${tip}, not the packet base ${input.packet.base}`,
      'Re-plan the batch on the bookmark’s current tip, or move the bookmark back to the base the orders were written against. A stale order is refused, never dispatched.',
    )
  const workingCopy = yield* workingCopyOf(root)
  if (workingCopy.parentCount !== 1 || workingCopy.commit === '')
    return yield* refused(
      `The working copy of ${root} is not one change on top of the packet base`,
      'Dispatch from a workspace whose working copy has exactly the packet base as its parent.',
    )
  const [parent] = yield* parentIdsOf(root)
  if (parent !== input.packet.base && workingCopy.commit !== input.packet.base)
    return yield* refused(
      `The workspace ${root} sits on ${parent ?? 'no base'}, not the packet base ${input.packet.base}`,
      'Create the dispatcher workspace from the packet base (a dedicated landing bookmark on that exact commit), then dispatch.',
    )
  const changed = yield* runJj(['diff', '--summary'], root)
  const summary = yield* answerOf(changed, `Cannot read the changes in ${root}`, 'Repair the workspace with `jj workspace update-stale`, then dispatch again.')
  const inventory = inventoryOf(summary)
  if (inventory.uncertain.length > 0)
    return yield* refused(
      `The workspace ${root} has a change this tool cannot read exactly: ${inventory.uncertain[0]}`,
      'Dispatch from a clean workspace: commit or discard the change, then dispatch again.',
    )
  if (inventory.changes.length > 0)
    return yield* refused(
      `The workspace ${root} already has ${inventory.changes.length} changed path(s), and none of them is this order’s work yet: ${pathsOf(inventory).join(', ')}`,
      'Dispatch from a clean workspace at the packet base: the executor’s changes are what `review` judges afterwards.',
    )
  const start: LocalStart = {
    id: input.order.itemId,
    agent: input.order.agent,
    project: root,
    base: input.packet.landing,
    instructions: input.order.instructions,
    // The hand-back reviews a finished attempt; one blocking start is the operator's whole dispatch step.
    wait: true,
  }
  return yield* Schema.decodeUnknownEffect(BacklogStartInput)(previewOf({ start, order: input.order, binding: input.binding })).pipe(
    Effect.mapError(error =>
      refused(
        `The dispatch input this tool built is not a backlog.start input: ${error.message}`,
        'This is a bug in the tool: the packet order and input disagree on a field.',
      ),
    ),
  )
})

/** The changed-path inventory of a workspace against the packet base, refused when it is too large or unreadable. */
const inventoryOfWorkspace = Effect.fn('workspace inventory')(function* (root: string, base: string) {
  const answer = yield* runJj(['diff', '--from', base, '--to', '@', '--summary'], root)
  const summary = yield* answerOf(
    answer,
    `Cannot read the changes of ${root} against ${base}`,
    'Repair the workspace with `jj workspace update-stale`, then review again.',
  )
  const lines = summary.split('\n').filter(line => line !== '')
  if (lines.length > maxInventoryLines)
    return yield* refused(
      `The workspace ${root} changed ${lines.length} paths against the packet base, past the ${maxInventoryLines} one order may own`,
      'Split the order or review the actual hand-back: an inventory this large cannot be one order’s work, and judging a truncated one would guess.',
    )
  const inventory = inventoryOf(summary)
  if (inventory.uncertain.length > 0)
    return yield* refused(
      `The workspace ${root} has a change this tool cannot read exactly: ${inventory.uncertain[0]}`,
      'Land or discard that path by hand, then review again: an inventory it cannot read exactly is never guessed.',
    )

  return inventory
})

/** The verdict line a script reads: `ALLOWED` or `REFUSED`, the order key, then what the inventory held. */
interface Verdict {
  readonly verdict: 'allowed' | 'refused'
  readonly key: string
  readonly changes: ReadonlyArray<ChangedPath>
  readonly unowned: ReadonlyArray<string>
}

/**
 * Review: the real changed paths from the planned base to the workspace's working copy, only when the workspace builds
 * on that base, has no merge and no conflict, and every path it names is one the order owns. The answer is a verdict;
 * committing, landing and enqueuing stay the operator's, after this and a matching diff.
 */
const review = Effect.fn('order review')(function* (input: { readonly packet: HandoffPacket; readonly order: HandoffOrder; readonly workspace: string }) {
  const root = yield* workspaceRoot(input.workspace)
  const workingCopy = yield* workingCopyOf(root)
  if (workingCopy.parentCount > 1)
    return yield* refused(
      `The working copy of ${root} is a merge of ${workingCopy.parentCount} parents`,
      'Review a linear attempt: an inventory of a merge cannot say which parent a changed path came from.',
    )
  // A base this repository does not have is refused as "not on the packet base", never as a resolved ancestry.
  const ancestry = yield* runJjRead(['log', '--no-graph', '-r', `${input.packet.base} & ::@`, '-T', 'commit_id ++ "\\n"'], root)
  const buildsOnBase = ancestry.exitCode === 0 && ancestry.stdout.split('\n').includes(input.packet.base)
  if (!buildsOnBase)
    return yield* refused(
      `The workspace ${root} does not build on the packet base ${input.packet.base}`,
      'Review the attempt workspace `backlog.start` recorded for this order, on the packet base; another workspace or base proves nothing about this order.',
    )
  const conflicted = yield* conflictedCommits(root)
  if (conflicted.length > 0)
    return yield* refused(
      `The workspace ${root} has ${conflicted.length} conflicted commit(s)`,
      'Resolve every conflict (`jj status` names the files), then review again: a conflicted tree is not a result to land.',
    )
  const inventory = yield* inventoryOfWorkspace(root, input.packet.base)

  const owned = new Set(input.order.own)
  const unowned = pathsOf(inventory).filter(path => !owned.has(path))
  return {
    verdict: unowned.length === 0 ? 'allowed' : 'refused',
    key: input.order.key,
    changes: inventory.changes,
    unowned,
  } satisfies Verdict
})

/** The commits in `base..tip`, each with how many parents it has: an attempt must be nonempty and every commit linear. */
const attemptRangeOf = Effect.fn('attempt range')(function* (root: string, base: string, tip: string) {
  const answer = yield* runJjRead(['log', '--no-graph', '-r', `${base}..${tip}`, '-T', 'commit_id ++ " " ++ parents.len() ++ "\\n"'], root)
  const lines = (yield* answerOf(
    answer,
    `Cannot read the commits from ${base} to ${tip} in ${root}`,
    'Repair the workspace with `jj workspace update-stale`, then run the hand-off again.',
  ))
    .split('\n')
    .filter(line => line !== '')

  return lines.map(line => {
    const [commit = '', parents = ''] = line.split(' ')
    return { commit, parentCount: Number(parents) }
  })
})

/**
 * Legacy receipt: the review's own ownership verdict, then the shape a legacy lander can import without a worker push —
 * a clean empty working-copy child over a nonempty, linear attempt inside the order's paths, and one exact canary branch
 * the operator named. Everything past the printed receipt is the owner's, on the designated writer.
 */
const legacyReceiptOf = Effect.fn('legacy receipt')(function* (input: {
  readonly packet: HandoffPacket
  readonly order: HandoffOrder
  readonly workspace: string
  readonly branch: string
}) {
  const branch = yield* Schema.decodeUnknownEffect(CanaryBranch)(input.branch).pipe(
    Effect.mapError(() =>
      refused(
        `The branch ${JSON.stringify(input.branch)} is not a canary lane a legacy hand-off may name`,
        `Name the order's own branch, ${canaryLanePrefix}<order> (for example ${canaryLanePrefix}legacy-handoff-receipt): this tool never guesses a branch and never matches a \`gm*\` glob.`,
      ),
    ),
  )
  const verdict = yield* review({ packet: input.packet, order: input.order, workspace: input.workspace })
  if (verdict.unowned.length > 0)
    return yield* refused(
      `The order owns ${input.order.own.length} path(s) and the workspace changed ${verdict.unowned.length} it does not: ${verdict.unowned.join(', ')}`,
      `Revert, move or commit only what the order owns (${input.order.own.join(', ')}), then print the receipt again.`,
    )
  const root = yield* workspaceRoot(input.workspace)
  const workingCopy = yield* workingCopyOf(root)
  if (workingCopy.parentCount !== 1)
    return yield* refused(
      `The working copy of ${root} is not one child of the commit to hand over`,
      'Hand over one linear attempt: leave a single empty working-copy change on top of the commit to land.',
    )
  const [tip] = yield* parentIdsOf(root)
  if (tip === undefined)
    return yield* refused(
      `The working copy of ${root} has no parent commit to pin`,
      'Commit the attempt (`jj describe` with its message, then `jj new`) so its tip is a real commit the writer can fetch.',
    )
  // The whole point of the check: what the worker wrote is in the commit, not in a filesystem the writer cannot fetch.
  const child = yield* runJj(['diff', '--from', tip, '--to', '@', '--summary'], root)
  const childSummary = yield* answerOf(
    child,
    `Cannot read the working copy of ${root} against ${tip}`,
    'Repair the workspace with `jj workspace update-stale`, then print the receipt again.',
  )
  if (childSummary !== '')
    return yield* refused(
      `The workspace ${root} has uncommitted changes over the reviewed commit ${tip}: ${childSummary.split('\n').join(', ')}`,
      'Commit every change of the attempt (`jj describe` with its message, then `jj new`), then print the receipt again: the legacy lander fetches the commit, never the filesystem.',
    )
  const range = yield* attemptRangeOf(root, input.packet.base, tip)
  if (range.length === 0)
    return yield* refused(
      `The attempt from ${input.packet.base} to ${tip} in ${root} changes nothing`,
      'Hand over a real attempt: a commit that changes nothing is not work to land.',
    )
  const merge = range.find(commit => commit.parentCount !== 1)
  if (merge !== undefined)
    return yield* refused(
      `The attempt from ${input.packet.base} to ${tip} is not linear: ${merge.commit} has ${merge.parentCount} parents`,
      'Hand over a linear attempt: one pinned commit per hand-off, since a merge cannot say which parent the writer lands.',
    )
  return yield* Schema.decodeUnknownEffect(LegacyReceipt)({
    orderKey: input.order.key,
    digest: input.packet.digest,
    base: input.packet.base,
    tip,
    branch,
  } satisfies LegacyReceipt).pipe(
    Effect.mapError(error =>
      refused(
        `The receipt this tool built is not one a legacy lander decodes: ${error.message}`,
        'This is a bug in the tool: the receipt and its contract disagree on a field.',
      ),
    ),
  )
})

const usage = `order-handoff — one planner order from its preview packet to the product operations that run and land it.

Usage:
  node tooling/fleet-lead/order-handoff.ts <packet-file> <order-key> <workspace> <dispatch|review|legacy-receipt [branch]>
  node tooling/fleet-lead/order-handoff.ts <packet-file> <order-key> <workspace> dispatch --worker <id> --account <id>

dispatch  Proves the packet's exact commit is the named landing bookmark's tip and the workspace sits clean on it, then
          prints ONE backlog.start input as JSON — the project, the landing bookmark (never the immutable hash), the
          order's item, agent, model and instructions — and nothing else. Add --worker <id> --account <id> (both, each
          once) to print the same input with the operator's own binding in \`execution\`: { workerId, account, model },
          the packet order's model included when it names one, and no top-level model or host.
review    Reads the real JJ changed-path inventory from the packet base to the workspace's working copy, deletions, both
          paths of a rename and uncommitted changes included, and prints ALLOWED or REFUSED. Committing, landing and
          enqueueing stay yours, after a matching diff.
legacy-receipt
          The one-way bridge for a host whose deploy key is read-only: the same ownership review, then a clean empty
          working-copy child over a nonempty, linear attempt and an exact ${canaryLanePrefix}<order> branch, and it prints
          ONE JSON receipt — orderKey, digest, base, tip, branch, all pinned commit ids. On the designated writer you
          fetch that exact commit through a read-only transport, compare the whole SHA, push that branch non-forced and
          verify the remote ref. This tool runs no push and edits no queue, and a refused writer ref holds the order.

It runs read-only JJ argv, starts no model and pushes nothing. A hostHint in the packet is a hint, never placement: the
attempt's run records where it really ran. Exit codes: 1 unexpected, 2 usage, 3 the packet is not the preview's, 4 the
hand-off is refused.`

/** The modes this tool answers; `legacy-receipt` takes the operator's branch as its one more argument. */
const modes = ['dispatch', 'review', 'legacy-receipt'] as const

const isMode = (value: string): value is (typeof modes)[number] => modes.some(mode => mode === value)

/** A usage refusal: what the arguments got wrong, and the whole usage so the next command is a copy away. */
const usageFailure = (message: string) => Effect.fail(new HandoffRefused({ code: 2, message, hint: usage }))

/** One parsed option: the binding both halves name, or the sentence saying what is wrong with what was typed. */
interface ParsedBinding {
  readonly binding: Binding | null
  readonly refusal: string | null
}

/**
 * The operator's binding as typed: `--worker <id> --account <id>`, each once, either order, and nothing after the four
 * arguments but those two. Neither is the local preview; one alone is refused, because half a binding would let a start
 * pick the account or the worker the operator did not approve. `hostHint` never fills either half.
 */
const bindingOf = (extra: ReadonlyArray<string>): ParsedBinding => {
  // Neither option is the local preview: the operator bound nothing, so nothing is bound.
  if (extra.length === 0) return { binding: null, refusal: null }
  const values = new Map<string, string>()
  for (let index = 0; index < extra.length; index += 2) {
    const flag = extra[index] ?? ''
    const value = extra[index + 1]
    if (flag !== '--worker' && flag !== '--account')
      return { binding: null, refusal: `After the four arguments dispatch takes only --worker <id> and --account <id>, not ${JSON.stringify(flag)}` }
    if (values.has(flag)) return { binding: null, refusal: `${flag} is named twice: each option is named once, with one value` }
    if (value === undefined || value === '' || value.startsWith('-'))
      return { binding: null, refusal: `The option ${flag} needs one non-empty value of its own, not ${JSON.stringify(value ?? '')}` }
    values.set(flag, value)
  }
  const workerId = values.get('--worker')
  const account = values.get('--account')
  if (workerId === undefined || account === undefined)
    return { binding: null, refusal: 'A binding names both halves: --worker <id> and --account <id>, never one alone.' }
  return { binding: { workerId, account }, refusal: null }
}

const program = Effect.gen(function* () {
  const args = yield* (yield* Stdio.Stdio).args
  if (args.includes('--help') || args.includes('-h')) return yield* Console.log(usage)
  const [packetFile, orderKey, workspace, mode, ...extra] = args
  if (packetFile === undefined || orderKey === undefined || workspace === undefined || mode === undefined || !isMode(mode))
    return yield* usageFailure('Invalid arguments.')
  const receiptMode = mode === 'legacy-receipt'
  const [branch] = extra
  if (receiptMode && extra.length !== 1) return yield* usageFailure('The receipt mode takes exactly one branch, and nothing after it.')
  if (mode === 'review' && extra.length !== 0) return yield* usageFailure('The review mode takes no further argument.')
  const parsed = mode === 'dispatch' ? bindingOf(extra) : { binding: null, refusal: null }
  if (parsed.refusal !== null) return yield* usageFailure(parsed.refusal)
  const packet = yield* readPacket(packetFile)
  const order = yield* orderOf(packet, orderKey)
  if (receiptMode) {
    const receipt = yield* legacyReceiptOf({ packet, order, workspace, branch: branch ?? '' })
    return yield* Console.log(JSON.stringify(receipt))
  }
  if (mode === 'dispatch') {
    const start = yield* dispatch({ packet, order, workspace, binding: parsed.binding })
    return yield* Console.log(JSON.stringify(start))
  }
  const verdict = yield* review({ packet, order, workspace })
  if (verdict.unowned.length > 0) {
    yield* Console.log(`REFUSED ${verdict.key} ${verdict.unowned.length}`)
    for (const path of verdict.unowned) yield* Console.log(`? ${path}`)
    return yield* Effect.fail(
      new HandoffRefused({
        code: 4,
        message: `The order owns ${order.own.length} path(s) and the workspace changed ${verdict.unowned.length} it does not`,
        hint: `Revert, move or commit only what the order owns (${order.own.join(', ')}), then review again.`,
      }),
    )
  }
  yield* Console.log(`ALLOWED ${verdict.key} ${pathsOf({ changes: verdict.changes, uncertain: [] }).length}`)
  for (const change of verdict.changes) {
    if (change.from === null) yield* Console.log(`${change.status} ${change.path}`)
    else yield* Console.log(`${change.status} ${change.from} => ${change.path}`)
  }
})

const codeOf = (error: unknown) => (error instanceof HandoffRefused ? error.code : 1)

/** Importing this module is free: it is a command only when it is the process's own entry (`node tooling/...`). */
if (import.meta.main)
  NodeRuntime.runMain(
    program.pipe(
      Effect.tapError(error => {
        if (error instanceof HandoffRefused) {
          return Console.error(error.code === 2 ? `order-handoff: ${error.message}\n${error.hint}` : `order-handoff: ${error.message}\nhint: ${error.hint}`)
        }
        return Console.error(`order-handoff: ${String(error)}`)
      }),
      Effect.provide(Layer.mergeAll(NodeServices.layer, Digest.layerWebCrypto)),
    ),
    {
      disableErrorReporting: true,
      teardown: (exit, onExit) => {
        if (Exit.isSuccess(exit)) {
          onExit(0)
          return
        }
        onExit(codeOf(Option.getOrUndefined(Cause.findErrorOption(exit.cause))))
      },
    },
  )
