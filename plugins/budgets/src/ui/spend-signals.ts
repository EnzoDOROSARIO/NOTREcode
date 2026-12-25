import { runsWatch } from '@notrecode/runs/contracts'
import { changeSignals } from '@notrecode/web-plugin/change-signals'
import { watchOf } from '@notrecode/web-plugin/followed-watch'

/** Spend lands with each model step a run commits; that, and every state a run reaches (a pause), is when a view reads the statuses again. */
export const spendSignals = changeSignals({
  watch: [
    watchOf(runsWatch, {
      input: { fromNow: true },
      about: ({ event }) => event._tag === 'Lifecycle' || (event._tag === 'Activity' && event.status === 'committed' && event.name.endsWith(':model')),
    }),
  ],
})
