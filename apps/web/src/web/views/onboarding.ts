import type * as Contracts from '@maocode/plugin-manager/contracts'
import { Effect, Schema, Stream } from 'effect'
import { Command, Subscription } from 'foldkit'
import { defineMessageUnion } from 'foldkit/message'
import { defineView } from 'foldkit/submodel'
import { Bundle } from 'foldkit-bundle'
import { describeError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'
import { contractValue } from './contract-value.ts'
import { placeable } from './lazy-bundle.ts'

const OnboardingReport = contractValue<Contracts.OnboardingReport>('OnboardingReport')

/**
 * The plugin-manager contract arrives with the first status read, beside the first paint: the module also carries the
 * plugin manager's operations, which only Settings needs.
 */
export const contracts = Effect.promise(() => import('@maocode/plugin-manager/contracts'))

export const Model = Schema.Struct({
  report: Schema.NullOr(OnboardingReport),
  /** Prompt answers by `<plugin>/<step>/<key>`. */
  answers: Schema.Record(Schema.String, Schema.String),
  /** The step whose action runs now (`<plugin>/<step>`). */
  running: Schema.String,
  /** The step shown open (`<plugin>/<step>`); `''` opens the first one left to do. Every other step is one row. */
  expanded: Schema.String,
  dismissed: Schema.Boolean,
  error: Schema.String,
})
export type Model = typeof Model.Type

export const Message = defineMessageUnion({
  Load: {},
  Loaded: { report: OnboardingReport },
  Answered: { key: Schema.String, value: Schema.String },
  Toggled: { key: Schema.String },
  Ran: { plugin: Schema.String, step: Schema.String },
  Skipped: { plugin: Schema.String, step: Schema.String, skipped: Schema.Boolean },
  Done: {},
  Dismissed: {},
  Failed: { message: Schema.String },
})
export type Message = typeof Message.Type

export const Load = Command.define('LoadOnboarding', {
  messages: [Message.Loaded, Message.Failed],
  execute: Effect.flatMap(contracts, ({ onboardingStatus }) => KernelClient.use(client => client.invoke(onboardingStatus, {}))).pipe(
    Effect.map(report => Message.Loaded({ report })),
    Effect.catch(error => Effect.succeed(Message.Failed({ message: describeError(error) }))),
  ),
})

const subscriptions = () =>
  Subscription.make<Model, Message, KernelClient>()(entry => ({
    // A plugin enabled or configured elsewhere may complete (or add) a step.
    generations: entry(
      {},
      {
        modelToDependencies: () => ({}),
        dependenciesToStream: () =>
          Stream.unwrap(KernelClient.use(client => Effect.succeed(client.generations))).pipe(
            Stream.drop(1),
            Stream.map(() => Message.Load()),
            Stream.catch(() => Stream.empty),
          ),
      },
    ),
  }))

/**
 * The first-run screen: `onboarding.status` as a checklist (trust, adopting CLI logins, a default model, approvals,
 * the network sandbox, session archives, a first thread), with the action that fixes each step and a per-step skip
 * (`onboarding.skip`, reversible). Shown on the empty page until every required step is done or skipped. Its update
 * and view (`onboarding-body.ts`) load with the first status read, right after boot.
 */
export const Onboarding = placeable(
  Bundle.lazy(
    {
      name: 'Onboarding',
      Model,
      Message,
      init: () => ({ model: { report: null, answers: {}, running: '', expanded: '', dismissed: false, error: '' }, commands: [Load()] }),
      subscriptions,
      while: defineView<Model, Message>((_model, h) => h.div([h.Id('onboarding'), h.Hidden(true)], [])),
    },
    () => import('./onboarding-body.ts').then(chunk => chunk.body),
  ),
)

export type OnboardingModel = Model
