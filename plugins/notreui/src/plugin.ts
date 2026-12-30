import { contribute } from '@notrecode/kernel/contribution'
import { definePlugin } from '@notrecode/kernel/plugin'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { DecisionCallers } from '@notrecode/runtime-contracts/decision-advice'
import { exposeTools } from '@notrecode/runtime-contracts/exposure'
import { contributeUi } from '@notrecode/runtime-contracts/ui'
import { messagesSend } from '@notrecode/threads/contracts'
import { migrate } from '@notrecode/storage'
import { Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { ProgramCheck } from './check.ts'
import { adviceOff, suggestComponents } from './component-advice.ts'
import { cardPanels, openCard } from './card-panel.ts'
import { notreuiCardOpen, notreuiCheck, notreuiSavedList, notreuiSavedRemove, notreuiSavedSave, notreuiSuggest, operations } from './contracts.ts'
import { entries as exposures } from './exposures.ts'
import { notreuiInstructions } from './instructions.ts'
import { NotreUiOptions } from './options.ts'
import { makeStore, migrations } from './store.ts'
import { attachUnsent } from './unsent.ts'
import { uiEntries } from './ui-metadata.ts'

/**
 * NOTREui, ported from `rune-betterui` (MIT): agents draw interactive cards in hidden `<!--notreui` comments, the page renders
 * them (`./ui`). Each card's values, lock and answers, and the thread's `@` values, are shared panels (`card-panel.ts`),
 * so every window and person sees them live; the cards a person pinned stay in this plugin's SQLite table (`store.ts`).
 * Which cards a later message closed is read from the thread's messages (`closed.ts`). Setup needs the `SqlClient` the entry point provides;
 * the instructions paragraph is on unless `instructions: false`.
 */
export const notreuiPlugin = (options: NotreUiOptions = {}) =>
  definePlugin({
    id: 'notreui',
    version: '0.1.0',
    operations,
    setup: Effect.gen(function* () {
      const settings = yield* Schema.decodeUnknownEffect(NotreUiOptions)(options)
      const sql = yield* SqlClient.SqlClient
      yield* migrate({ plugin: 'notreui', migrations })
      const store = makeStore(sql, { maxSaved: settings.maxSaved })

      const advises = settings.componentAdvice === 'decide'

      return [
        DecisionCallers.declare({
          plugin: 'notreui',
          callers: [
            {
              id: 'components',
              operation: notreuiSuggest.id,
              question: 'Which kinds of component suit the data an agent describes?',
              setting: 'plugins.builtin.notreui.config.componentAdvice',
              active: advises,
            },
          ],
        }),
        contributeUi({ plugin: 'notreui', entries: [...uiEntries] }),
        whenLoaded(exposeTools({ name: 'notreui', entries: exposures })),
        contribute(notreuiCheck).impl({ name: 'lang', strength: 'default', run: input => Effect.sync(() => ProgramCheck.check(input.source)) }),
        contribute(notreuiSuggest).impl({ name: 'judge', strength: 'default', run: input => (advises ? suggestComponents(input) : Effect.succeed(adviceOff)) }),
        // A card's values and its thread's `@` values are shared panels; the send of a message answers and closes cards.
        ...cardPanels,
        contribute(notreuiCardOpen).impl({ name: 'shared-panels', strength: 'default', run: openCard({ card: store.keptCard, shared: store.keptShared }) }),
        // What the person set on a card and never sent rides along with their next own message (`unsent.ts`).
        whenLoaded(contribute(messagesSend).prepare({ name: 'notreui-unsent', map: attachUnsent })),
        contribute(notreuiSavedList).impl({ name: 'sqlite', strength: 'default', run: input => store.listSaved(input) }),
        contribute(notreuiSavedSave).impl({ name: 'sqlite', strength: 'default', run: input => store.save(input) }),
        contribute(notreuiSavedRemove).impl({ name: 'sqlite', strength: 'default', run: input => store.remove(input) }),
        ...(settings.instructions === false ? [] : [whenLoaded(notreuiInstructions({ advises }))]),
      ]
    }),
  })
