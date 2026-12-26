import { runsWatch } from '@notrecode/runs/contracts'
import { changeEvents } from '@notrecode/web-plugin/change-signals'
import { watchOf } from '@notrecode/web-plugin/followed-watch'
import { Stream } from 'effect'
import { SpendChanges } from './spend-changes.ts'

/**
 * When a view's live read (`LiveRead` paces it) asks for the statuses again: spend lands with each model step a run
 * commits, every state a run reaches (a pause) counts too, and so does every write Settings › Budgets makes.
 */
export const spendSignals = Stream.merge(
  changeEvents({
    watch: [
      watchOf(runsWatch, {
        input: { fromNow: true },
        about: ({ event }) => event._tag === 'Lifecycle' || (event._tag === 'Activity' && event.status === 'committed' && event.name.endsWith(':model')),
      }),
    ],
  }),
  SpendChanges.changes,
)
