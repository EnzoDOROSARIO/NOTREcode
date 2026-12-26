import { defineOperation } from '@notrecode/kernel/operation'
import { Schema } from 'effect'

/**
 * How a server has a held run driven in a process of the run's own project. The runs plugin asks and drives, the host
 * that can start processes answers (`notre serve`), so both name the two operations from here.
 */

/**
 * Starts a held run in a process of its own project, whose settings the asking server does not apply: `started`, also
 * while a process started earlier still works on the run, or `busy`, ask again later. Where no host can start processes
 * the answer is `noHost` and the run waits for a person; so it is for a project nobody trusts, whoever asks.
 */
export const runsHostHeld = defineOperation({
  id: 'runs.hostHeld',
  kind: 'mutation',
  description:
    'Internal to a server: starts one held run in a process of its own trusted project, so it runs with that project’s settings. At most `limit` such processes at once: `busy` when they all work, `failed` when it could not be started, `noHost` when nobody trusts that project. Runs only when a server looks after a held run.',
  input: Schema.Struct({ runId: Schema.String, project: Schema.String, limit: Schema.Int }),
  output: Schema.Struct({ outcome: Schema.Literals(['started', 'busy', 'failed', 'noHost']) }),
})

/** What the process `runs.hostHeld` started does; it ends once this answers. */
export const runsTakeHeld = defineOperation({
  id: 'runs.takeHeld',
  kind: 'mutation',
  description:
    'Internal to a process started for one held run: drives that run, and what it starts, with the settings of the project it was booted in, or leaves it held. Answers once this process drives nothing more. Runs only when a server started that process.',
  input: Schema.Struct({ runId: Schema.String }),
  output: Schema.Struct({}),
})
