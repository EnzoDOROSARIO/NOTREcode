import { Command, Component } from '@effect/ui'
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

/** The model this browser's new threads start on; `null` when none is stored, it no longer decodes, or there is no storage. */
export const readNewThreadModel = (): AgentChoice | null => store.read()

/** Stores the pick, or forgets it (`null`): the next new-thread page then starts on the installation's route. */
export const RememberNewThreadModel = Command.make('RememberNewThreadModel', { args: { pick: NewThreadModel } }, ({ pick }) =>
  Effect.sync(() => store.write(pick)).pipe(Effect.as(Component.noop)),
)
