import { Caller, defineCliCommand, Output, render, failure } from '@maocode/cli-plugin'
import { Effect, Schema } from 'effect'
import { inboxList, inboxMarkAllRead, inboxMarkRead } from '../contracts.ts'
import { itemLine } from '../lines.ts'

/**
 * `mao inbox`: what needs the caller, "needs you" first; `--all` includes read rows. The bare path is why the command is
 * a contribution: a generated `inbox.list` would sit at `mao inbox list`.
 */
export const list = defineCliCommand({
  args: Schema.Struct({}),
  flags: Schema.Struct({ all: Schema.optionalKey(Schema.Boolean.annotate({ description: 'Include read items.' })) }),
  run: ({ flags }) =>
    Effect.gen(function* () {
      const caller = yield* Caller
      const out = yield* Output
      const all = flags.all === true
      const page = yield* caller.invoke(inboxList, { status: all ? 'all' : 'unread' })
      // What needs an answer is separated from what is only for information, so a quiet inbox does not read as work.
      const needsYou = page.items.filter(item => item.needsYou).length
      const information = page.items.length - needsYou
      const split = needsYou === 0 ? `nothing needs you; ${information} for information.` : `${needsYou} needs you, ${information} for information.`
      yield* render(
        page,
        page.items.length === 0
          ? out.line(all ? 'the inbox is empty.' : 'nothing unread; `mao inbox --all` shows read items too.')
          : Effect.gen(function* () {
              yield* out.line(split)
              yield* Effect.forEach(page.items, item => out.line(itemLine(item)), { discard: true })
              // The way on: clear a row, or widen the listing to the ones already read.
              yield* out.line('`mao inbox read <id…>` marks items read; `mao inbox --all` shows read items too.')
            }),
      )
    }),
})

/** What the caller named: ids to mark read, or every unread row. Both, or neither, is a usage failure. */
const targets = (ids: ReadonlyArray<string> | undefined, all: boolean) => {
  const [first, ...rest] = ids ?? []
  if (all === (first !== undefined))
    return Effect.fail(
      failure(
        all ? 'pass ids or --all, not both' : 'name the items to mark read',
        'Run `mao inbox read <id…>` with ids from `mao inbox`, or `mao inbox read --all`.',
        'missing_required',
      ),
    )
  if (first === undefined) return Effect.succeed({ kind: 'all' as const })
  const nonEmpty: [string, ...Array<string>] = [first, ...rest]
  return Effect.succeed({ kind: 'ids' as const, ids: nonEmpty })
}

/** `mao inbox read <id…> | --all`: two operations under one spelling, so it cannot be a generated command either. */
export const read = defineCliCommand({
  args: Schema.Struct({ ids: Schema.optionalKey(Schema.Array(Schema.String.annotate({ description: 'Item ids from `mao inbox`.' }))) }),
  flags: Schema.Struct({ all: Schema.optionalKey(Schema.Boolean.annotate({ description: 'Mark every unread item read.' })) }),
  run: ({ args, flags }) =>
    Effect.gen(function* () {
      const caller = yield* Caller
      const out = yield* Output
      const chosen = yield* targets(args.ids, flags.all === true)
      const result = chosen.kind === 'all' ? yield* caller.invoke(inboxMarkAllRead, {}) : yield* caller.invoke(inboxMarkRead, { ids: chosen.ids })
      yield* render(result, out.line(`marked ${result.marked} read`))
    }),
})
