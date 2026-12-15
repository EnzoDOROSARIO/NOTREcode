import { Command, Component } from '@effect/ui'
import { type ComposerRoute, composerSeat } from '@notrecode/web-plugin/composer-route'
import { Effect, Schema } from 'effect'
import { deviceStore } from '@notrecode/web-plugin/device-store'
import { AgentChoice } from './shell-model.ts'

/**
 * The model this browser picked last, in any thread: the new-thread page starts on it (owner, 2026-12-13: "when i choose
 * a model in a thread, the same model should be pre-picked when i create a new one"), as t3code's sticky model and the
 * folder `start-memory.ts` keeps. Kept in this browser only, so a pick never changes what threads started elsewhere (the
 * CLI, an automation, a delegation) run on: that stays the installation's `agent-loop.modelRoute` (Use for new threads),
 * which pressing that button puts back here too. The role from the composer's agent select is not carried over.
 */

/** The storage key holding the model new threads start on in this browser. */
export const newThreadModelKey = 'notrecode.newThread.model'

const NewThreadModel = Schema.NullOr(AgentChoice)

const store = deviceStore(newThreadModelKey, NewThreadModel, null)

/** The pick as the composer seat names a route, for a plugin that reads it (`composerSeat.newThread`). */
const routeOf = (pick: AgentChoice | null): ComposerRoute | null =>
  pick === null
    ? null
    : {
        agent: pick.id,
        model: pick.route?.model ?? pick.model,
        effort: pick.route?.effort ?? pick.effort ?? '',
        account: pick.route?.account ?? '',
        accountName: pick.accountName ?? '',
      }

/** Keeps `composerSeat.newThread` on what this browser's new threads start on. */
const published = (pick: AgentChoice | null) => {
  composerSeat.newThread.publish(routeOf(pick))
  return pick
}

/** The model this browser's new threads start on; `null` when none is stored, it no longer decodes, or there is no storage. */
export const readNewThreadModel = (): AgentChoice | null => published(store.read())

/** Stores the pick, or forgets it (`null`): the next new-thread page then starts on the installation's route. */
export const RememberNewThreadModel = Command.make('RememberNewThreadModel', { args: { pick: NewThreadModel } }, ({ pick }) =>
  Effect.sync(() => store.write(published(pick))).pipe(Effect.as(Component.noop)),
)
