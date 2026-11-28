import { Schema as S } from 'effect'
import { Effect, Schema } from 'effect'
import { Command } from 'foldkit'
import { defineMessageUnion } from 'foldkit/message'
import { defineView } from 'foldkit/submodel'
import { Bundle } from 'foldkit-bundle'
import { describeError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'
import { placeable } from './lazy-bundle.ts'

/**
 * The first-run card's host. The card is an Effect UI island (`views/onboarding-component.ts`) drawing the page's own
 * `#onboarding` section: the host takes that section's place in the DOM, next to the card, and the body moves the shell's
 * element into it (`onboarding-body.ts`), which keeps `#onboarding`, its `[hidden]` and its children where the layout and
 * the system tests read them (`first-view.system.test.ts` reads them through the page).
 *
 * The shell reads the checklist (`onboarding.status`, once and on every generation) and hands it to the island as props;
 * the island tells the page when a write landed (read again) and when the person dismissed the card.
 */
export const Model = Schema.Struct({
  /** The single key the element's Mounts run with: the shell's `Refresh` bumps it, so the place is put back. */
  placed: Schema.Int,
  /** The checklist the page read, as JSON: a new report remounts the card with fresh props. */
  report: S.String,
  /** The card stays away until the next load: the person dismissed it. */
  dismissed: Schema.Boolean,
  /**
   * Whether the card is on screen: a report that is not complete yet, and not dismissed. The shell reads it to keep the
   * empty page down to one prompt (VISION §2.13): an unfinished first run is the prompt, so the starter tasks wait.
   */
  visible: Schema.Boolean,
  error: Schema.String,
})
export type Model = typeof Model.Type

export const Message = defineMessageUnion({
  Loaded: { report: Schema.String },
  Failed: { message: Schema.String },
  Refresh: {},
  Refreshed: {},
  Placed: {},
  Dismissed: {},
})
export type Message = typeof Message.Type

/**
 * The checklist, by operation id: the card and its contract own the decoded type, so the page only carries the answer
 * across as JSON. A plugin that is off fails the read, which the card shows as its error line.
 */
const LoadOnboarding = Command.define('LoadOnboarding', {
  messages: [Message.Loaded, Message.Failed],
  execute: KernelClient.use(client =>
    client.invokeById('onboarding.status', {}).pipe(
      Effect.match({
        onSuccess: report => Message.Loaded({ report: JSON.stringify(report) }),
        onFailure: error => Message.Failed({ message: describeError(error) }),
      }),
    ),
  ),
})

/** The card's chunk loads the first time the shell draws this view, never at boot (`onboarding-body.ts`). */
let loadOnboarding: () => void = () => {}

const initialModel: typeof Model.Type = { placed: 0, report: 'null', dismissed: false, visible: false, error: '' }

const onboarding = Bundle.lazy(
  {
    name: 'Onboarding',
    Model,
    Message,
    init: () => ({ model: initialModel, commands: [LoadOnboarding()] }),
    while: defineView<Model, Message>((_model, h) => {
      loadOnboarding()
      return h.div([], [])
    }),
  },
  () => import('./onboarding-body.ts').then(chunk => chunk.body),
)

export const Onboarding = placeable(onboarding)

loadOnboarding = onboarding.load
