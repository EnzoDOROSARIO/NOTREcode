import { contribute, contributeEach, Verdict } from '@notrecode/kernel/contribution'
import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { exposeTools } from '@notrecode/runtime-contracts/exposure'
import { Effect, Queue, Ref } from 'effect'
import { AssistDeliverRefused, type AssistDelivery, assistDeliver } from './contracts.ts'

/**
 * The helper's side of an invite (A4): it contributes `assist.deliver` to the kernel `notre assist` runs, so the host a
 * one-liner reached can hand its pairing link over, and nothing else.
 *
 * The operation does not pair here: it puts the delivery on a queue the command consumes, because the command owns the
 * terminal (it is the side that shows the match code) and the session credentials. That keeps the plugin free of a
 * transport and testable with a queue.
 *
 * Who may call it: a paired device of this installation (`did:key:`), which the relay only lets in once it paired with the
 * peer link the invite printed. Every other caller is refused by the admit guard, and an invite is delivered once.
 */

export interface AssistInviteOptions {
  /** Where a delivery waits for `notre assist` to pair with it. */
  readonly deliveries: Queue.Queue<AssistDelivery>
}

export const assistInvitePlugin = (options: AssistInviteOptions) =>
  definePlugin({
    id: 'assist-invite',
    version: '0.1.0',
    operations: [assistDeliver],
    setup: Effect.gen(function* () {
      const delivered = yield* Ref.make<ReadonlySet<string>>(new Set())

      return [
        contributeEach({
          select: operation => operation.id === assistDeliver.id,
          build: operation => ({
            phase: 'admit',
            name: 'assist-deliver-paired-host',
            guard: () =>
              Effect.gen(function* () {
                const caller = (yield* CurrentInvocation).participant.id

                if (caller.startsWith('did:key:')) return Verdict.allow
                return Verdict.deny(
                  `${operation.id} is delivered by the paired host of an invite, not by a local caller: run \`notre assist\` and let the other person's line print its own request`,
                )
              }),
          }),
        }),
        exposeTools({
          name: 'assist',
          entries: [
            {
              _tag: 'Tool',
              operation: assistDeliver.id,
              title: 'Deliver a help-session pairing',
              destructive: false,
            },
          ],
        }),
        contribute(assistDeliver).impl({
          name: 'assist-deliver',
          run: input =>
            Effect.gen(function* () {
              const known = yield* Ref.get(delivered)
              if (known.has(input.invite))
                return yield* new AssistDeliverRefused({
                  message: `invite ${input.invite} already delivered a pairing link`,
                  hint: 'Run `notre assist` again on the helper’s machine for a fresh one-line command; an invite is single use.',
                })
              yield* Ref.update(delivered, current => new Set([...current, input.invite]))
              yield* Queue.offer(options.deliveries, input)

              return { accepted: true }
            }),
        }),
      ]
    }),
  })
