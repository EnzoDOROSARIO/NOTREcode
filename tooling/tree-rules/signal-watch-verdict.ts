import { Effect } from 'effect'
import { signalWatches } from './rules/signal-watches.ts'
import type { TreeVerdict } from './verdict.ts'

/**
 * The files that still follow a watch directly which only signals, and how many times. This list may only get shorter:
 * a new view follows `changeSignals`, and a file that moved to it is deleted here (plans/work/reads-after-reconnect.md,
 * item rcnvws2k). Never add a file or raise a count.
 */
const leftToMove: ReadonlyMap<string, number> = new Map([
  ['apps/web/src/web/shell/shell-subscriptions.ts', 1],
  ['apps/web/src/web/shell/turn-steps.ts', 3],
  ['apps/web/src/web/views/context-column-component.ts', 1],
  ['apps/web/src/web/web-settings.ts', 1],
  ['plugins/agent-loop/src/ui/live-work.ts', 1],
  ['plugins/agent-loop/src/ui/question-card.ts', 1],
  ['plugins/agent-loop/src/ui/questions.ts', 1],
  ['plugins/ai-accounts/src/ui/settings-accounts.ts', 1],
  ['plugins/backlog/src/ui/board.ts', 1],
  ['plugins/budgets/src/ui/budgets.ts', 1],
  ['plugins/budgets/src/ui/chip.ts', 1],
  ['plugins/config/src/ui/settings-form.ts', 1],
  ['plugins/delegation/src/ui/thread-changes.ts', 1],
  ['plugins/inbox/src/ui/inbox-feed.ts', 1],
  ['plugins/processes/src/ui/process-changes.ts', 1],
  ['plugins/threads/src/ui/thread-line.ts', 1],
  ['plugins/threads/src/ui/thread-view-part.ts', 1],
  ['plugins/tools-core/src/ui/files.ts', 1],
  ['plugins/usage/src/ui/usage.ts', 1],
  ['plugins/workstream/src/ui/thread-work-banner.ts', 1],
])

const verdictFile = 'tooling/tree-rules/signal-watch-verdict.ts'
const marksFile = 'tooling/tree-rules/rules/signal-watches.ts'

type Follows = { readonly direct: number; readonly unmarked: ReadonlyArray<string> }

/** The unmarked watches, the direct follows beyond the list, and the entries of the list that are done. */
export const judgeSignalWatches = (found: ReadonlyMap<string, Follows>, left: ReadonlyMap<string, number> = leftToMove) => [
  ...[...found].flatMap(([file, { direct, unmarked }]) => [
    ...unmarked.map(watch => ({
      file,
      message: `${file} follows ${watch}, which nobody marked: say in ${marksFile} whether it sends its state first ('state') or only what changes next ('signals')`,
    })),
    ...(direct <= (left.get(file) ?? 0)
      ? []
      : [
          {
            file,
            message: `${file} follows ${direct} watch(es) that only signal, ${left.get(file) ?? 0} listed: a change during a lost connection would stay unseen. Follow changeSignals (@notrecode/web-plugin/change-signals) instead; the list in ${verdictFile} may only get shorter`,
          },
        ]),
  ]),
  ...[...left].flatMap(([file, listed]) => {
    const direct = found.get(file)?.direct ?? 0
    return direct >= listed
      ? []
      : [
          {
            file: verdictFile,
            message: `stale entry: ${file} lists ${listed} direct follow(s) and has ${direct}; lower or delete it, the list may only get shorter`,
          },
        ]
  }),
]

export const signalWatchVerdict: TreeVerdict = {
  id: signalWatches.id,
  title: 'a view reads again after a lost connection: it follows no watch directly that only signals',
  judge: ({ tree }) => Effect.sync(() => judgeSignalWatches(tree.factsOf(signalWatches))),
}
