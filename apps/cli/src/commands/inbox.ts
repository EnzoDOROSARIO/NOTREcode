import { type AttentionItem, inboxList, inboxMarkAllRead, inboxMarkRead } from '@maocode/inbox/contracts'
import { Effect } from 'effect'
import { withCaller } from '../caller.ts'
import { cliErrors } from '../errors.ts'
import { formats } from '../format.ts'
import { Output, render } from '../output.ts'
import type { RemoteTarget } from '../remote-flags.ts'

/** The inbox is a runtime built-in: the core profile serves it. */
const core = { capabilities: [] } as const

/** The command that acts on a row (dogfooding F13: `Review: default finished (1 files)` named none). */
const nextCommand = (item: AttentionItem) => {
  if (item.source?.kind === 'review') return `mao review show ${item.source.id}`
  if (item.runId === null) return undefined
  if (item.kind === 'needsApproval') return `mao runs approve ${item.runId}`
  if (item.kind === 'failed') return `mao runs show ${item.runId}`
  return undefined
}

export const itemLine = (item: AttentionItem) => {
  const next = nextCommand(item)
  return [
    item.id,
    item.needsYou ? '!' : ' ',
    item.status === 'unread' ? '*' : ' ',
    item.kind,
    formats.isoTime(item.updatedAt),
    item.title,
    item.runId === null ? (item.thread ?? '') : `run ${item.runId}`,
    ...(next === undefined ? [] : [next]),
  ].join('\t')
}

/** The calling participant's rows, "needs you" first; `--all` includes read ones. */
const list = (target: RemoteTarget, options: { readonly all: boolean }) =>
  withCaller(target, core, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const page = yield* caller.invoke(inboxList, { status: options.all ? 'all' : 'unread' }).pipe(Effect.mapError(cliErrors.renderError))
      yield* render(
        page,
        page.items.length === 0
          ? out.line(options.all ? 'the inbox is empty.' : 'nothing unread; `mao inbox --all` shows read items too.')
          : Effect.forEach(page.items, item => out.line(itemLine(item)), { discard: true }),
      )
    }),
  )

/** Marks rows read: the given ids, or every unread row with `--all`. */
const read = (target: RemoteTarget, options: { readonly ids: ReadonlyArray<string>; readonly all: boolean }) =>
  withCaller(target, core, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const [first, ...rest] = options.ids
      if (options.all === (first !== undefined))
        return yield* cliErrors.failure(
          options.all ? 'pass ids or --all, not both' : 'name the items to mark read',
          'Run `mao inbox read <id…>` with ids from `mao inbox`, or `mao inbox read --all`.',
          'missing_required',
        )
      const result =
        first === undefined
          ? yield* caller.invoke(inboxMarkAllRead, {}).pipe(Effect.mapError(cliErrors.renderError))
          : yield* caller.invoke(inboxMarkRead, { ids: [first, ...rest] }).pipe(Effect.mapError(cliErrors.renderError))
      yield* render(result, out.line(`marked ${result.marked} read`))
    }),
  )

/** The inbox commands, grouped so the module has one export. */
export const inbox = { list, read }
